# 데스크톱과 노트북에서 함께 작업하기

`main`에는 코드와 `data/`의 수집 데이터를 포함합니다. 기존 `backups/`는 한 번만
`backup-2026-10-01` 태그에 보관하고 이후 일반 업로드에서는 제외합니다.
가상환경, 인증정보, 임시 파일도 제외합니다. Git LFS 없이 일반 Git을 사용합니다.
현재 데이터의 파일 크기는 약 1.46GB, 보관 백업은 약 0.75GB이며 Git 이력·가상환경을
위한 여유 공간도 필요합니다. 백업은 main 작업 폴더에서 빠져도 Git 이력에는 남습니다.

## 노트북 최초 설정

노트북에도 Git과 Python 3.11 이상을 설치합니다. 노트북용 SSH 키를 별도로 만들어
GitHub 계정에 등록합니다. 데스크톱의 개인키를 저장소에 넣거나 복사할 필요는 없습니다.

```powershell
git clone git@github.com:shadow7qe7/finance.git
cd finance
py -3.11 -m venv .venv
.venv\Scripts\python.exe -m pip install -e .
.venv\Scripts\python.exe scripts/serve_price_viewer.py
```

브라우저에서 http://127.0.0.1:8765 를 엽니다. 데이터 조회에는 KRX 로그인이 필요 없습니다.
Python 버전이 다르면 설치한 3.11 이상 버전에 맞게 `py -3.11` 옵션을 바꾸면 됩니다.
새 수집 시에는 각 컴퓨터의 로컬 터미널에서 KRX에 로그인합니다.

## 작업을 다른 컴퓨터로 넘기기

먼저 작업을 시작할 컴퓨터에서, 수집기와 조회 서버를 종료한 상태로 받습니다.

```powershell
git pull --ff-only
```

작업 및 수집을 마친 컴퓨터에서 수집기를 종료하고 저장합니다.

```powershell
git add .
git commit -m "Update collected market data"
git push
```

그 뒤 다른 컴퓨터에서 다시 `git pull --ff-only`를 실행하면 됩니다. 자동 동기화는
아니므로 수집만 실행하고 push하지 않으면 다른 컴퓨터에는 반영되지 않습니다.

`data/catalog.sqlite`는 자동 병합할 수 없는 바이너리 파일입니다. 두 컴퓨터에서
동시에 별도로 수집하거나 검토 기록을 변경하지 말고, 한쪽에서 push한 뒤 다른 쪽에서
pull하여 이어서 작업합니다. 충돌이 나면 임의로 한쪽 파일을 덮어쓰지 말고 먼저
양쪽 데이터와 카탈로그를 보관합니다.

## 이번에 한 번 보관한 백업 꺼내기

백업 파일은 최신 `main` 작업 폴더에 자동으로 펼쳐지지 않습니다. 백업이 없는
노트북에서 필요할 때만 아래 명령으로 가져옵니다. 기존 로컬 `backups/`가 있으면
같은 경로의 파일을 덮어쓸 수 있으므로 먼저 별도 보관합니다.

```powershell
git fetch origin tag backup-2026-10-01
git restore --source=backup-2026-10-01 --worktree -- backups
```

복원한 파일과 앞으로 생성할 백업은 `.gitignore`에 의해 일반 `git add .`에서 제외됩니다.
데스크톱의 현재 백업도 삭제하지 않았습니다. 이미 업로드한 보관 태그는 갱신하지 않습니다.

수집 데이터의 과거 Parquet 버전과 Git 이력 때문에 저장소 용량은 계속 증가할 수 있습니다.
개별 파일이 커지거나 업로드량이 늘어나면 저장 방식을 다시 검토해야 합니다.
`.gitignore`는 인증정보·환경 파일·가상환경·로그와 실행 중 SQLite 임시 파일도 제외합니다.
