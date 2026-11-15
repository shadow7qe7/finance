# 국내 주식·ETF 일봉 수집기

ETF 구성종목도 `2026-01-01`부터 최신 거래일까지 일별로 수집하고 차트 아래에서 날짜 조회·기간 비교할 수 있습니다.
수집 명령: `.venv\Scripts\python.exe -m kr_market_data collect-etf-holdings` · [사용법](docs/etf-holdings.md)
ETF 구성 이력은 날짜별 Parquet, 수집 이력·최신 검색 자료는 `data/etf_holdings_catalog.sqlite`에 저장합니다.
기존 SQLite 자료는 수집을 중단한 뒤 `migrate-etf-holdings` 명령으로 검증·이전할 수 있으며 원본을 보관합니다.

현재 단계는 데이터 수집 기반입니다. 웹사이트·전략 엔진·배당 재투자 계산기는 아직 구현하지 않았습니다.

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
Optuna TPE로 특정 종목의 설정 후보를 탐색하고 탐색/미사용 구간 성과를 분리해 표시합니다.
계산은 로컬 CPU, 개인 설정은 브라우저 프로필, 결과는 서버 메모리에만 저장합니다.
[실행·사용 방법 및 가격 해석](docs/backtesting.md)을 확인하세요.

## 배당 및 실제 계좌 시뮬레이션의 남은 작업

배당률(DIV), DPS는 현금 지급 이벤트 목록이 아닙니다. 배당락일·기준일·실제 지급일·주당 지급액·출처와 기간별 수집 완전성을 확인해야 합니다. 테이블만 준비했고 실제 이벤트 수집은 아직 연결하지 않았습니다. `distribution_reinvestment_ready=false`가 이를 나타냅니다.

원주가로 보유자산을 평가하려면 분할·병합·합병 등의 권리 변화도 반영해야 합니다. 수정주가 비율만으로 모든 권리 이벤트를 추정하지 않습니다. 현재 백테스트는 저장 가격과 가상 소수 보유량을 사용합니다. 기업행사 수집, 배당 재투자, 조건 조합 편집기와 포트폴리오 엔진은 다음 단계입니다.

최신 확인 결과와 데이터 출처 검토는 [docs/data-feasibility.md](docs/data-feasibility.md)를 참고하세요.
