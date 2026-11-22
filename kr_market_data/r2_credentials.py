"""R2 publisher credentials for the current desktop user."""
import ctypes
from getpass import getpass
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile


FIELDS = {
    'R2_ACCOUNT_ID': 'Cloudflare Account ID',
    'R2_ACCESS_KEY_ID': 'R2 Access Key ID',
    'R2_SECRET_ACCESS_KEY': 'R2 Secret Access Key',
}


def credentials_path():
    return Path(os.environ['LOCALAPPDATA']) / 'kr-market-data' / 'r2-credentials.dpapi'


def _dpapi(data, *, encrypt):
    class Blob(ctypes.Structure):
        _fields_ = [('size', ctypes.c_uint32), ('data', ctypes.c_void_p)]

    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    function = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    function.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.POINTER(Blob),
                         ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob)]
    function.restype = ctypes.c_int
    free = ctypes.WinDLL('kernel32').LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.addressof(buffer))
    output = Blob()
    # Current-user protection with CRYPTPROTECT_UI_FORBIDDEN (also works for scheduled runs).
    if not function(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(output)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(output.data, output.size)
    finally:
        free(output.data)


def _validated(values):
    if not isinstance(values, dict) or not all(isinstance(values.get(k), str) and values[k].strip() for k in FIELDS):
        raise ValueError('R2 계정 ID와 두 키를 모두 입력하세요.')
    values = {k: values[k].strip() for k in FIELDS}
    if not re.fullmatch(r'[0-9a-fA-F]{32}', values['R2_ACCOUNT_ID']):
        raise ValueError('Cloudflare Account ID는 32자리 16진수입니다.')
    return values


def _prompt(values):
    for name, label in FIELDS.items():
        if not values.get(name):
            if not sys.stdin.isatty():
                raise ValueError('로컬 터미널에서 configure-r2를 실행하거나 R2 환경변수를 설정하세요.')
            values[name] = (input if name == 'R2_ACCOUNT_ID' else getpass)(label + ': ')
    return _validated(values)


def configure():
    if os.name != 'nt':
        raise ValueError('암호화 파일 저장은 Windows에서 지원합니다. 이 환경에서는 R2 환경변수를 사용하세요.')
    values = _prompt({})
    encrypted = _dpapi(json.dumps(values).encode('utf-8'), encrypt=True)
    path = credentials_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
    try:
        temporary.write_bytes(encrypted)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def load():
    values = {k: os.getenv(k) for k in FIELDS}
    if all(values.values()):
        return _validated(values)
    if os.name == 'nt':
        try:
            encrypted = credentials_path().read_bytes()
        except FileNotFoundError:
            pass
        else:
            try:
                return _validated(json.loads(_dpapi(encrypted, encrypt=False)))
            except (OSError, ValueError):
                raise ValueError('저장된 R2 인증정보를 읽을 수 없습니다. configure-r2로 다시 등록하세요.') from None
    return _prompt(values)
