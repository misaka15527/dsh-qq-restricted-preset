"""Use handles relative to a locked directory for all model-directed I/O."""

import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack, contextmanager
import json
import msvcrt
import os
import re
import sys
from uuid import uuid4


class UnicodeString(c.Structure):
    _fields_ = [("length", w.USHORT), ("capacity", w.USHORT), ("data", c.c_void_p)]


class ObjectAttributes(c.Structure):
    _fields_ = [
        ("length", w.ULONG), ("root", w.HANDLE), ("name", c.POINTER(UnicodeString)),
        ("flags", w.ULONG), ("security", c.c_void_p), ("qos", c.c_void_p),
    ]


class IoStatus(c.Structure):
    _fields_ = [("status", c.c_void_p), ("information", c.c_size_t)]


class FileInfo(c.Structure):
    _fields_ = [
        ("attributes", w.DWORD), ("created", w.FILETIME), ("accessed", w.FILETIME),
        ("written", w.FILETIME), ("volume", w.DWORD), ("size_high", w.DWORD),
        ("size_low", w.DWORD), ("links", w.DWORD), ("id_high", w.DWORD), ("id_low", w.DWORD),
    ]


class RenameInfo(c.Structure):
    _fields_ = [
        ("replace", w.BOOL), ("root", w.HANDLE), ("length", w.DWORD), ("name", w.WCHAR),
    ]


class DirectoryEntry(c.Structure):
    _fields_ = [
        ("next", w.DWORD), ("index", w.DWORD),
        ("times_and_sizes", c.c_int64 * 6), ("attributes", w.DWORD),
        ("name_length", w.DWORD), ("ea_size", w.DWORD), ("short_length", c.c_byte),
        ("short_name", w.WCHAR * 12), ("id", c.c_int64), ("name", w.WCHAR),
    ]


kernel = c.WinDLL("kernel32", use_last_error=True)
ntdll = c.WinDLL("ntdll")


def api(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


create_file = api(kernel, "CreateFileW", w.HANDLE, w.LPCWSTR, w.DWORD, w.DWORD,
                  c.c_void_p, w.DWORD, w.DWORD, w.HANDLE)
drive_type = api(kernel, "GetDriveTypeW", w.UINT, w.LPCWSTR)
close_handle = api(kernel, "CloseHandle", w.BOOL, w.HANDLE)
file_info = api(kernel, "GetFileInformationByHandle", w.BOOL, w.HANDLE, c.POINTER(FileInfo))
enumerate_info = api(kernel, "GetFileInformationByHandleEx", w.BOOL, w.HANDLE, c.c_int,
                     c.c_void_p, w.DWORD)
set_info = api(kernel, "SetFileInformationByHandle", w.BOOL, w.HANDLE, c.c_int,
               c.c_void_p, w.DWORD)
nt_open = api(ntdll, "NtCreateFile", w.LONG, c.POINTER(w.HANDLE), w.ULONG,
              c.POINTER(ObjectAttributes), c.POINTER(IoStatus), c.c_void_p,
              w.ULONG, w.ULONG, w.ULONG, w.ULONG, c.c_void_p, w.ULONG)
nt_set_info = api(ntdll, "NtSetInformationFile", w.LONG, w.HANDLE, c.POINTER(IoStatus),
                  c.c_void_p, w.ULONG, w.ULONG)
nt_status = api(ntdll, "RtlNtStatusToDosError", w.ULONG, w.LONG)

READ_DATA = 0x0001
WRITE_DATA = 0x0002
READ_ATTRIBUTES = 0x0080
DELETE = 0x10000
SYNCHRONIZE = 0x100000
SHARE_READ = 1
SHARE_WRITE = 2
FILE_OPEN = 1
FILE_CREATE = 2
DIRECTORY = 0x0010
REPARSE = 0x0400
OPEN_REPARSE_POINT = 0x00200000
INVALID_HANDLE = c.c_void_p(-1).value
LIMIT = 1024 * 1024
FORBIDDEN = re.compile(r'[<>:"|?*\x00-\x1f]')
DEVICE_NAME = re.compile(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])", re.I)


def path_parts(value):
    parts = value.replace("/", "\\").split("\\")
    if len(parts) > 64 or any(
        not part or part in (".", "..") or part.endswith((".", " "))
        or FORBIDDEN.search(part) or DEVICE_NAME.fullmatch(part.split(".")[0].rstrip())
        or len(part.encode("utf-16-le")) > 510
        for part in parts
    ):
        raise ValueError("只接受工作区内的普通相对路径。")
    return parts


def check_handle(handle, directory):
    info = FileInfo()
    if not file_info(handle, c.byref(info)):
        raise c.WinError(c.get_last_error())
    if (info.attributes & REPARSE or bool(info.attributes & DIRECTORY) != directory
            or not directory and info.links != 1):
        raise ValueError("拒绝链接、重解析点和类型不匹配的路径。")


@contextmanager
def open_child(parent, name, directory=False, create=False):
    encoded = name.encode("utf-16-le")
    buffer = c.create_string_buffer(encoded + b"\0\0")
    unicode_name = UnicodeString(len(encoded), len(encoded) + 2, c.addressof(buffer))
    # OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE. Each open names exactly one entry.
    attributes = ObjectAttributes(c.sizeof(ObjectAttributes), parent, c.pointer(unicode_name),
                                  0x1040, None, None)
    status = IoStatus()
    handle = w.HANDLE()
    access = SYNCHRONIZE | READ_ATTRIBUTES | (WRITE_DATA | DELETE if create else READ_DATA)
    options = OPEN_REPARSE_POINT | 0x20 | (0x01 if directory else 0x40)
    sharing = (SHARE_READ | SHARE_WRITE) if directory else 0
    result = nt_open(c.byref(handle), access, c.byref(attributes), c.byref(status), None,
                     0, sharing, FILE_CREATE if create else FILE_OPEN, options, None, 0)
    if result < 0:
        raise c.WinError(nt_status(result))
    try:
        check_handle(handle, directory)
        yield handle.value
    finally:
        close_handle(handle)


def open_root(stack, root):
    drive, tail = os.path.splitdrive(root)
    if not re.fullmatch(r"[a-zA-Z]:", drive) or not tail.startswith("\\"):
        raise ValueError("工作区根必须是本地绝对路径。")
    # Start on a local volume. Never resolve a user path with Win32 path parsing.
    drive_root = drive + "\\"
    if drive_type(drive_root) not in (2, 3):
        raise ValueError("工作区必须位于本地磁盘。")
    parts = path_parts(tail[1:])
    handle = create_file(drive_root, READ_DATA | READ_ATTRIBUTES, SHARE_READ | SHARE_WRITE,
                         None, 3, 0x02000000 | OPEN_REPARSE_POINT, None)
    if handle == INVALID_HANDLE:
        raise c.WinError(c.get_last_error())
    stack.callback(close_handle, handle)
    check_handle(handle, True)
    for part in parts:
        handle = stack.enter_context(open_child(handle, part, directory=True))
    return handle


def list_directory(handle):
    buffer = c.create_string_buffer(65536)
    entries = []
    while enumerate_info(handle, 10, buffer, len(buffer)):
        offset = 0
        while True:
            item = DirectoryEntry.from_buffer(buffer, offset)
            start = offset + DirectoryEntry.name.offset
            name = buffer.raw[start:start + item.name_length].decode("utf-16-le")
            if name not in (".", "..") and not item.attributes & REPARSE:
                # JSON string quoting keeps line breaks in names unambiguous.
                entries.append(json.dumps(name, ensure_ascii=False) +
                               ("/" if item.attributes & DIRECTORY else ""))
                if len(entries) >= 500:
                    return "\n".join(entries + ["（最多列出 500 项）"])
            if not item.next:
                break
            offset += item.next
    if c.get_last_error() != 18:  # ERROR_NO_MORE_FILES
        raise c.WinError(c.get_last_error())
    return "\n".join(entries)


def file_stream(handle, write=False):
    # Duplicate so the Python stream and the original lock have independent ownership.
    import _winapi

    process = _winapi.GetCurrentProcess()
    duplicate = _winapi.DuplicateHandle(process, handle, process, 0, False, 2)
    try:
        fd = msvcrt.open_osfhandle(duplicate, os.O_BINARY | (os.O_WRONLY if write else os.O_RDONLY))
    except OSError:
        close_handle(duplicate)
        raise
    return os.fdopen(fd, "wb" if write else "rb")


def write_file(parent, name, text):
    data = text.encode("utf-8")
    if len(data) > LIMIT:
        raise ValueError("文件超过 1 MiB。")
    try:
        with open_child(parent, name):
            pass
    except FileNotFoundError:
        pass

    # Replace the directory entry atomically, never open an existing file for writing.
    # Even if the target is swapped after validation, the rename cannot write through it.
    with open_child(parent, ".qq-write-" + uuid4().hex, create=True) as temporary:
        try:
            with file_stream(temporary, write=True) as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())

            encoded = name.encode("utf-16-le")
            buffer = c.create_string_buffer(max(c.sizeof(RenameInfo), RenameInfo.name.offset + len(encoded)))
            info = RenameInfo.from_buffer(buffer)
            # A single-component name with a null RootDirectory renames in place.
            info.replace, info.root, info.length = True, None, len(encoded)
            c.memmove(c.addressof(buffer) + RenameInfo.name.offset, encoded, len(encoded))
            status = IoStatus()
            result = nt_set_info(temporary, c.byref(status), buffer, len(buffer), 10)
            if result < 0:  # FileRenameInformation
                raise c.WinError(nt_status(result))
        except BaseException:
            delete_pending = w.BOOL(True)
            set_info(temporary, 4, c.byref(delete_pending), c.sizeof(delete_pending))
            raise
    return "已写入文件。"


def run(root, operation, args):
    path = args["path"]
    parts = [] if path == "." and operation == "list" else path_parts(path)
    if operation == "read-qq-image":
        size_limit = args["maxBytes"]
        if len(parts) != 1 or type(size_limit) is not int or not 1 <= size_limit <= 64 * LIMIT:
            raise ValueError("QQ 图片附件参数无效。")
        with ExitStack() as stack:
            parent = open_root(stack, root)
            with open_child(parent, parts[0]) as file, file_stream(file) as stream:
                data = stream.read(size_limit + 1)
        if len(data) > size_limit:
            raise ValueError("QQ 图片附件超过大小限制。")
        return data

    with ExitStack() as stack:
        parent = open_root(stack, root)
        for part in parts if operation == "list" else parts[:-1]:
            parent = stack.enter_context(open_child(parent, part, directory=True))
        if operation == "list":
            return list_directory(parent)
        if operation == "write":
            return write_file(parent, parts[-1], args["text"])
        if operation != "read":
            raise ValueError("未知工作区操作。")
        with open_child(parent, parts[-1]) as file, file_stream(file) as stream:
            data = stream.read(LIMIT + 1)
        if len(data) > LIMIT:
            raise ValueError("文件超过 1 MiB。")
        return data.decode("utf-8")


if __name__ == "__main__":
    try:
        arguments = json.loads(sys.stdin.buffer.read(6 * LIMIT + 16384))
        output = run(sys.argv[1], sys.argv[2], arguments)
        sys.stdout.buffer.write(output if isinstance(output, bytes) else output.encode("utf-8"))
    except UnicodeError:
        sys.stdout.buffer.write("路径或文件不是有效的 Unicode 文本。".encode("utf-8"))
        sys.exit(1)
    except ValueError as error:
        sys.stdout.buffer.write(str(error).encode("utf-8"))
        sys.exit(1)
    except (OSError, KeyError, TypeError):
        sys.stdout.buffer.write("路径不可用、受限制或操作失败。".encode("utf-8"))
        sys.exit(1)
