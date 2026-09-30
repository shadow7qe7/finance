import getpass
import os
import sys


def ensure_krx_credentials():
    """Ask locally before importing pykrx; do not write credentials to disk."""
    if os.environ.get("KRX_ID") and os.environ.get("KRX_PW"):
        return
    if not sys.stdin.isatty():
        raise RuntimeError("KRX 로그인이 필요합니다. 로컬 터미널에서 실행하여 아이디·비밀번호를 입력하거나 KRX_ID/KRX_PW 환경변수를 설정해 주세요.")
    login_id = os.environ.get("KRX_ID") or input("KRX 로그인 아이디: ").strip()
    password = os.environ.get("KRX_PW") or getpass.getpass("KRX 로그인 비밀번호 (화면에 표시되지 않음): ")
    if not login_id or not password:
        raise RuntimeError("KRX 아이디와 비밀번호가 모두 필요합니다.")
    os.environ["KRX_ID"] = login_id
    os.environ["KRX_PW"] = password
