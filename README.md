# 국내 주식·ETF 일봉 수집기

### Google 계정 프리셋과 공유

운영 사이트의 **내 설정 프로필 → Google 계정 프리셋 · 공유 링크**에서 로그인하고 현재 프로필을 계정에 저장합니다. 다른 기기에서는 같은 계정으로 로그인해 **내 브라우저로 복사**를 누르세요. 계정당 최대 20개를 저장할 수 있습니다. 저장된 프리셋을 선택해 링크를 만들면 링크를 가진 사람이 로그인 없이 종목 목록을 확인하고 설정을 복사할 수 있습니다. 원본을 갱신해도 링크는 생성 당시 설정을 보여줍니다. 공유 해제 또는 계정 프리셋 삭제 시 해당 링크의 접근이 종료됩니다.

Pages의 Production 환경에 Google 웹 클라이언트 ID를 `GOOGLE_CLIENT_ID`로 설정하고 Google 콘솔의 승인된 JavaScript 원본에 운영 사이트 주소를 등록합니다. Pages Functions는 기존 비공개 `MARKET_DATA` R2 바인딩의 `presets/v1/users/` 아래에 계정 프리셋과 공유 시점 사본을 저장합니다. 웹 코드 배포로 적용되며 PC의 시장 데이터 게시 명령과 독립적으로 동작합니다. 로컬 Python 서버에서는 브라우저 프로필과 코드 가져오기·내보내기를 사용할 수 있습니다.

### 전체 데이터 최신성 확인과 R2 통합 게시

수집을 마친 뒤 프로젝트 루트에서 한 줄로 네 자료를 게시합니다.

```powershell
.venv\Scripts\python.exe -m kr_market_data publish
```

먼저 최근 완료 거래일의 주식 원주가·수정주가, ETF 가격, 양 시장의 투자자 매매와 투자지표, 당일 상장 ETF 전체의 구성종목을 확인합니다. 기준일은 수집기와 같은 한국시간 18시 기준이며, 휴장 여부가 로컬 자료로 확인되지 않으면 KRX 거래일 달력을 조회합니다. 최신성 검사는 해당 거래일의 수집 범위를 확인합니다. 과거 전 기간의 누락 감사는 별도입니다.

미완료 항목이 있으면 재수집할 명령을 표시하고 업로드 전에 멈춥니다. 모두 준비되면 가격 → 투자자 매매(월별 집계 포함) → ETF 구성종목 → 조건검색 자료 순서로 게시합니다. R2 오류로 중단되면 이전 단계는 이미 게시된 상태이며, 같은 명령을 다시 실행하면 됩니다.

```powershell
# 최신성만 확인
.venv\Scripts\python.exe -m kr_market_data publish --check-only

# 최신성 확인 후 로컬에서 네 게시 단계를 모의 실행
.venv\Scripts\python.exe -m kr_market_data publish --dry-run
```

### 가격 차트를 Cloudflare Pages에 게시하기

기존 `collect`로 가격을 수집한 다음 프로젝트 루트에서 실행합니다.

```powershell
# 새 환경에서 R2 게시 도구 설치 (최초 한 번)
uv pip install --python .venv\Scripts\python.exe -e ".[r2]"

# R2에 접속하지 않고 게시할 종목 수, Parquet 수, 바이트 확인
.venv\Scripts\python.exe -m kr_market_data publish-prices --dry-run

# 현재 가격 파일과 검색 목록 게시
.venv\Scripts\python.exe -m kr_market_data publish-prices
```

기본 버킷은 `orca-market-data`입니다. 다른 버킷을 쓰면 `--bucket 이름`을 지정하고 Pages의 `MARKET_DATA` 바인딩도 같은 버킷으로 연결하세요.
Cloudflare R2에서 이 버킷에만 **Object Read & Write** 권한을 준 S3 자격 증명을 만드세요.
Windows에서는 아래 명령을 한 번 실행해 Account ID, Access Key ID, Secret Access Key를 입력하세요.

```powershell
.venv\Scripts\python.exe -m kr_market_data configure-r2
```

게시 명령은 `%LOCALAPPDATA%\kr-market-data\r2-credentials.dpapi`에 현재 Windows 계정으로 암호화한 키를 사용합니다.
키 교체 시 같은 명령을 다시 실행하세요. 다른 PC나 Windows 계정에서는 별도로 등록합니다.
`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` 세 환경변수가 모두 설정돼 있으면 해당 값을 우선 사용합니다.

게시 명령은 로컬 가격 카탈로그가 가리키는 주식 원주가·수정주가와 ETF 제공 가격을 `prices/v1/` 아래에 저장합니다.
모든 파일이 준비된 뒤 `prices/v1/index.json`을 교체합니다. 중단되면 같은 명령으로 재개하세요.
게시가 끝나면 현재 목록에서 사용하는 가격 파일과 목록 파일을 보관하고, `prices/v1/` 아래의 이전 게시 파일을 자동 삭제합니다.
결과의 `deleted`와 `deleted_bytes`로 삭제한 파일 수와 용량을 확인할 수 있습니다. 업로드 중에는 두 버전이 잠시 공존합니다.
업로드나 정리가 중단되면 같은 작업 공간에서 게시 명령을 다시 실행하세요. 로컬 수집 이력과 직접 올린 `005930/` 파일은 정리 대상에서 제외합니다.
동시에 게시하는 모든 PC에 이 버전을 사용하세요. 다른 PC가 게시 도중 영구적으로 중단된 경우, 해당 프로세스가 종료되었음을 확인한 뒤 버킷의 `prices/v1/publisher.json` 잠금을 지우면 다른 작업 공간에서 이어갈 수 있습니다.
Pages API 변경을 처음 한 번 배포한 후에는 데이터 갱신 때 게시 명령만 실행하면 됩니다.
사이트의 `/api/securities`에서 목록 기준일과 종목을 확인할 수 있습니다.

### 투자자 매매·ETF 구성종목 이력 게시

각 수집이 끝나면 같은 버킷에 다음 명령으로 일별 Parquet과 조회용 날짜 목록을 게시합니다.

```powershell
.venv\Scripts\python.exe -m kr_market_data publish-investor-flows
.venv\Scripts\python.exe -m kr_market_data publish-etf-holdings
```

두 명령 모두 `--bucket`과 `--dry-run`을 지원합니다. 날짜별 목록은 각각 `investor-flows/v1/index.json`, `etf-holdings/v1/index.json`에서 찾을 수 있습니다.
새 거래일을 추가하면 앞선 거래일도 보관합니다. 같은 날짜를 재수집하면 모든 업로드를 완료한 후 목록을 바꾸고 참조가 끝난 파일을 정리합니다.
여러 ETF가 공유하는 파일은 마지막 ETF의 참조가 끝날 때 정리합니다. 기존 거래일이나 해당 날짜의 시장·ETF가 로컬 목록에서 빠졌다면 게시를 중단합니다.
게시가 끝나면 Pages의 주식 차트에서 투자자별 매매현황을, ETF 차트에서 구성종목과 기간별 변화를 볼 수 있습니다.
**ETF 구성종목 검색** 탭은 ETF마다 가장 최근에 저장한 구성으로 검색합니다. **투자자 포트폴리오** 탭은 지정한 시장과 기간의 매매를 합산합니다.
가격·수급·구성종목은 각각 해당 게시 명령을 실행한 시점에 갱신됩니다. 수급 차트는 최근 20거래일을 종목 범위별 압축 파일 하나로 조회합니다.

웹 화면은 Pages API를 통해 공개용 데이터 파일을 읽고 기간 합산과 검색을 브라우저의 Web Worker에서 수행합니다. 긴 기간을 처음 조회하면 양쪽 시장의 일별 파일을 내려받는 데 시간이 걸릴 수 있습니다.
API를 직접 호출하면 작은 조회에는 JSON 결과를, 대량 조회에는 HTTP 202와 `route`, `search`, `worker`를 돌려줍니다. 같은 사이트에서 `new Worker(worker)`로 작업자를 열고 `{route, search}`를 보내면 `message` 이벤트로 `{result}` 또는 `{error}`를 받습니다.
작업자 소스를 수정한 후에는 `npm ci`와 `npm run build:history`를 실행하고 생성된 `web/history-worker.js`도 함께 배포합니다.

ETF 구성종목도 `2026-01-01`부터 최신 거래일까지 일별로 수집하고 차트 아래에서 날짜 조회·기간 비교할 수 있습니다.
수집 명령: `.venv\Scripts\python.exe -m kr_market_data collect-etf-holdings` · [사용법](docs/etf-holdings.md)
ETF 구성 이력은 날짜별 Parquet, 수집 이력·최신 검색 자료는 `data/etf_holdings_catalog.sqlite`에 저장합니다.
기존 SQLite 자료는 수집을 중단한 뒤 `migrate-etf-holdings` 명령으로 검증·이전할 수 있으며 원본을 보관합니다.

백테스트와 자동 탐색은 브라우저에서 실행합니다. Pages 배포 시 새 가격 품질 정보를 포함하도록 `publish-prices`를 한 번 실행하세요.

### 주식 투자지표 별도 수집

아래 명령은 2026년 1월 1일부터 최근 완료 거래일까지 코스피·코스닥 주식의 KRX 일별 투자지표와 시가총액(원)을 받습니다. 시장별로 같은 거래일의 전종목 시세와 투자지표를 종목코드로 연결합니다. 시가총액 열이 없는 이전 파일은 조회 기간의 마지막 거래일만 자동 갱신하며, 이전 날짜의 투자지표는 계속 사용할 수 있습니다.

```powershell
.venv\Scripts\python.exe -m kr_market_data collect-fundamentals
```

하루만 확인하려면 `--start 20260102 --end 20260102 --markets KOSPI`를 붙이세요. 더 오래된 지표가 필요하면 시작일을 앞당길 수 있습니다. 과거 정정이나 실패한 재수집을 다시 시도할 때는 해당 기간에 `--force`를 사용하세요.

- 저장 위치는 `data/fundamentals/<시장>/<YYYY-MM-DD>.parquet`입니다. 거래일·시장·종목코드·종목명과 EPS·BPS·DPS(원), PER·PBR(배), 배당수익률(%)을 저장합니다. 파일 메타데이터에 출처와 수집 시각(UTC)이 있습니다.
- KRX 원본의 빈칸과 대시는 결측값으로, 실제 숫자 0과 음수는 그대로 보존합니다. 실패 날짜와 시장은 `reports/fundamentals.json`에서 확인할 수 있습니다.
- 120주 이평선은 기존 가격 이력의 완료된 주간 종가로 계산합니다. 투자지표 파일의 날짜는 조회 기준 거래일입니다. EPS 등이 매년 증가했는지 **사업연도 실적 기준**으로 판단하려면 해당 연도와 공시일을 확인할 수 있는 연간 재무자료가 별도로 필요합니다.

## 확정한 요구사항

- 현재 상장된 KOSPI/KOSDAQ 주식 전체와 국내 상장 ETF 전체. KONEX/ETN 제외.
- 2010-01-01부터 종목별 제공 가능한 구간을 저장. 최초 관측일을 상장일로 단정하지 않음.
- 수집 후 시장·상품 유형으로 매매 대상 선택. 상세 상품 분류는 후속 작업.
- 기본값: 당일 신호·당일 정규장 종가 매매. 선택: 전일 신호·당일 종가 매매.
- 배당·분배금 재투자 필요. 시간외 거래 재현 제외.
- 현재 생존 종목 기준의 생존편향을 결과에 표시. 이후 상장폐지되어도 기존 데이터 보존.

## 실행

투자자별 종목 일일 매매현황은 `collect-investor-flows`로 별도 수집합니다.
기본 기간은 2026-01-01부터 최신 완료 거래일까지이며, 개인·외국인·기관 세부 구분의
매수/매도/순매수 금액·수량을 저장합니다. 실행 방법과 웹 조회 API는
[투자자별 매매현황 안내](docs/investor-flows.md)를 참고하세요.

Python 3.11 이상 권장. 이 작업공간에는 `.venv`를 구성했습니다.

다른 컴퓨터에서 코드·수집 데이터를 받으려면 [노트북 설정 및 동기화 안내](docs/laptop-setup.md)를 참고하세요. 기존 백업은 `backup-2026-10-01` 태그에 한 번만 보관합니다.

```powershell
# 새 환경을 만들 때만 실행
uv venv --python 3.11 .venv
uv pip install --python .venv\Scripts\python.exe -e .

# 조회 가능 여부 확인. 실패 항목이 있으면 종료 코드 2.
.venv\Scripts\python.exe -m kr_market_data diagnose

# 수정주가를 KRX에서 2010년부터 받을 수 있는지 원주가와 대조
.venv\Scripts\python.exe -m kr_market_data diagnose --history

# 전체 시장 목록을 확인한 뒤 첫 3종목만 이력 수집
.venv\Scripts\python.exe -m kr_market_data collect --limit 3

# 전체 수집 / 이후 같은 명령으로 갱신·재개
.venv\Scripts\python.exe -m kr_market_data collect

# 전체 기간 재조회: 공급자 과거 정정 반영
.venv\Scripts\python.exe -m kr_market_data collect --force

.venv\Scripts\python.exe -m kr_market_data status
.venv\Scripts\python.exe -m unittest discover -s tests -v
```

`diagnose`와 `collect` 실행 시 인증정보가 없으면 로컬 터미널에서 KRX 아이디·비밀번호를 요청합니다. 비밀번호는 화면에 표시하지 않으며 파일로 저장하지 않습니다. 비대화형 실행에서는 조회 전에 중단하고 입력 방법을 안내합니다. 예약 실행은 실행 프로세스의 `KRX_ID`, `KRX_PW` 환경변수를 사용합니다. 인증정보를 채팅이나 소스에 넣지 말고 로컬에서 설정합니다. 아래 입력은 PowerShell 명령 기록에 실제 비밀번호를 남기지 않습니다. `.env` 파일 자동 로딩은 지원하지 않습니다.

```powershell
$env:KRX_ID = Read-Host 'KRX 로그인 ID'
$krxSecret = Read-Host 'KRX 비밀번호' -AsSecureString
$env:KRX_PW = [System.Net.NetworkCredential]::new('', $krxSecret).Password
.venv\Scripts\python.exe -m kr_market_data diagnose
# 완료 후 해당 세션의 인증정보 제거
Remove-Item Env:KRX_ID, Env:KRX_PW
```

수집 명령도 인증정보를 설정한 동일 PowerShell 세션에서 실행해야 합니다. 인증 설정만으로 조회 성공을 보장하지는 않습니다.

## 데이터와 재개 동작

검토 목록 생성, 문제 구간 재조회, 정정 후보 적용은 [품질 검토 안내](docs/quality-review.md)를 참고하세요.

`data/catalog.sqlite`에는 날짜별 종목 목록, 최신 데이터 파일 경로, 수집 시도 이력, 배당 이벤트용 테이블을 저장합니다. `data/bars/시장/코드/가격구분/버전.parquet`에는 일봉을 저장합니다. 매번 새 파일을 완성한 뒤 카탈로그를 바꾸므로 실패한 갱신이 기존 데이터를 덮어쓰지 않습니다.

- 주식 `raw`: pykrx → KRX, 원주가.
- 주식 `adjusted`: pykrx 내부 KRX 어댑터의 `adjusted=True`로 조회. 네이버 경로의 과거 범위 부족을 피하기 위해 pykrx 1.2.9로 고정. 실제 장기 조회는 `diagnose --history`로 확인. 수정 기준은 보수적으로 `provider_at_fetch_time`으로 기록.
- ETF `etf_provider`: pykrx → KRX. 조정 방식의 개별 검증 전까지 명시적으로 구분.
- 날짜·시가·고가·저가·종가·거래량 필수. 거래대금/NAV 등은 응답에 있는 경우 보존하며 누락값을 0으로 꾸미지 않음.
- 출처, pykrx 버전, 조회 종료일, 수집 시각, 해시 기록.
- 원주가·ETF·수정주가 모두 최근 10일을 겹쳐 증분 갱신. 수정주가는 겹치는 거래일의 OHLC가 정확히 같고 정상 거래일이 3개 이상일 때만 이어 붙임. 거래량만 바뀌면 최신 응답으로 갱신하며 전체 재조회하지 않음. 비교 거래일 확보를 위해 기존 저장 자료의 최근 60일 안에서 시작일을 자동 확장. 가격 변경·날짜 누락·비교 자료 부족이면 해당 수정주가 이력만 전체 재조회. 자세한 예외와 설정은 [증분 갱신 안내](docs/incremental-updates.md) 참고.
- 빈 응답은 성공이나 상장폐지로 취급하지 않음. 세 시장의 목록을 모두 받아야 종목 스냅샷 공개.
- 거래량 0인 행 보존, `tradable=false`. 실제 거래정지 사유를 확정하는 필드는 아님.
- 거래량이 양수이고 종가가 있지만 시가·고가·저가 모두 0인 행은 원본을 저장하고 `missing_ohl_with_volume=true`, `tradable=false`로 표시. 종목은 `needs_review`로 집계하며 원인 확인 전 매매에 사용하지 않음. 확인 필요 날짜는 카탈로그에 기록. 나머지 정상 행도 함께 보존.
- 관측 시작 이후 달력상 누락을 `needs_review`로 표시. 검증된 비상장 구간은 기대 거래일에서 제외. 같은 기준일의 저장된 검토 대상은 `skipped`에 포함. `collect` 종료 시 새 이상만 자동 재확인하며, 기존 확인 기록은 파일 버전이 바뀌어도 날짜·가격이 같으면 유지. `review --recheck`는 수동 조사용으로 유지.
- 수정주가는 원주가의 최초 관측일부터 달력을 대조하므로 앞부분이 잘린 응답도 `needs_review`로 집계. 원주가 참조가 없을 때도 완전성을 확정하지 않음.
- 수정주가의 OHLC 관계 불일치가 1원 이내이면 원본 값을 보존하고 `ohlc_rounding_warning` 표시. 실제 반올림이 원인이라는 확정 판정은 아님. 더 큰 불일치와 원주가 불일치는 오류 날짜·가격을 기록하고 실패 처리.
- 품질 검증 버전 2 이전 데이터는 다음 수집 실행에서 한 차례 전체 재조회·검증. 기존 파일은 보존하며 `--force`가 필요하지 않음.
- `success`, `needs_review`, `failed`는 종목 수가 아닌 가격 이력 수. 주식은 raw/adjusted 2개, ETF는 1개. `review_deferred`는 `skipped`의 부분집합. 저장된 이상은 경고를 유지하며, 이번 실행의 수집·자동 재확인·보정 요청 실패가 있을 때 종료 코드 2. 기존 이상만 남으면 종료 코드 0. 성공은 배당 포함 수익률 계산 가능성을 뜻하지 않음.
- 18시 이전 실행은 전날까지를 후보로 잡고 지수 데이터로 실제 거래일 확인. 자동 스케줄 등록은 아직 하지 않음.
- `--end`는 지정 기준일 수집 옵션. 이미 더 최신 데이터가 있으면 `--force`여도 해당 이력은 건너뛰어 카탈로그를 과거로 되돌리지 않음. 과거 시점 연구는 별도의 데이터 디렉토리와 보관 버전을 사용. 기본 실행은 최신 완료 거래일 기준.

동시에 여러 수집 프로세스를 실행하지 마세요. 이 버전은 직렬 실행을 전제로 합니다. 과거 버전 파일은 재현을 위해 보관하므로 저장 공간은 증가합니다. 재현할 때 카탈로그에 기록된 파일만 읽어야 하며, 전체 Parquet 경로를 glob으로 읽으면 과거 버전이 중복됩니다.

## 백테스트와 자동 탐색

가격 탐색기의 **백테스트 · 자동 탐색** 탭에서 주식·ETF 최대 10개를 독립 비교합니다.
단순 보유·일간/주간 이평 교차·일간 RSI 전략, 비용·슬리피지, 다음 거래일 시가 체결을 지원합니다.
브라우저의 TPE 탐색기가 특정 종목의 설정 후보를 고르고 미사용 구간에서 평가합니다.
브라우저 작업자가 가격 자료를 받아 계산합니다. 설정은 브라우저 프로필에, 실행 결과는 탭 메모리에 보관합니다.
[실행·사용 방법 및 가격 해석](docs/backtesting.md)을 확인하세요.

## 배당 및 실제 계좌 시뮬레이션의 남은 작업

배당률(DIV), DPS는 현금 지급 이벤트 목록이 아닙니다. 배당락일·기준일·실제 지급일·주당 지급액·출처와 기간별 수집 완전성을 확인해야 합니다. 테이블만 준비했고 실제 이벤트 수집은 아직 연결하지 않았습니다. `distribution_reinvestment_ready=false`가 이를 나타냅니다.

원주가로 보유자산을 평가하려면 분할·병합·합병 등의 권리 변화도 반영해야 합니다. 수정주가 비율만으로 모든 권리 이벤트를 추정하지 않습니다. 현재 백테스트는 저장 가격과 가상 소수 보유량을 사용합니다. 기업행사 수집, 배당 재투자, 조건 조합 편집기와 포트폴리오 엔진은 다음 단계입니다.

최신 확인 결과와 데이터 출처 검토는 [docs/data-feasibility.md](docs/data-feasibility.md)를 참고하세요.

### 종목 조건검색과 관심 종목 알림

로컬 가격 탐색기의 **종목 조건검색 · 알림**에서 조건을 추가한 뒤 **종목 검색**을 누릅니다. EPS·PER·PBR·BPS·DPS·배당수익률의 기준값과 연속 증감, 수정종가와 120주 이평 간의 차이(%)를 AND 또는 OR로 조합합니다. 주가 조건에는 해당 투자지표 기준일의 수정종가와 완료된 주간 종가 120개가 필요합니다. 전년 비교는 같은 달·일 기준이며 직전 7일 이내의 저장 자료까지 사용합니다.

알림을 받으려면 해당 종목을 선택하고 현재 조건을 등록하세요. 사이트가 열린 동안 5분마다 최신 자료를 확인하며, 전체·개별 알림을 켜거나 끌 수 있습니다. 등록 조건과 최근 알림은 브라우저에 저장합니다.

로컬 서버는 저장한 파일을 직접 사용합니다. Cloudflare에서는 웹 코드 배포 후 아래 명령으로 검색 자료를 게시합니다. 가격이나 투자지표를 갱신한 뒤 다시 게시하면 새 자료로 검색하고 알림을 확인할 수 있습니다.

```powershell
.venv\Scripts\python.exe -m kr_market_data publish-fundamentals
```
