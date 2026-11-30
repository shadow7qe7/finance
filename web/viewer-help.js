/* In-page manual. Opening help never changes the workspace or a running job. */
(() => {
  'use strict';
  const topics = [
    {id:'overview', group:'기본 사용', title:'처음 오셨나요?', keywords:'시작 화면 탭 순서 안내', html:`
      <p>이 페이지는 <strong>내 PC에 수집해 둔 주식·ETF 데이터</strong>를 살펴보고, 과거에 매매 규칙을 적용했다면 어떤 결과가 나왔을지 시험하는 도구입니다. 실시간 시세나 실제 주문 기능은 아닙니다.</p>
      <ol><li><strong>차트 · 주식 / ETF</strong>: 종목의 가격, 보조지표, 투자자 매매현황 또는 ETF 구성종목을 확인합니다.</li><li><strong>ETF 구성종목 검색</strong>: 특정 주식이 들어 있거나 빠져 있는 ETF를 찾습니다.</li><li><strong>백테스트 · 자동 탐색</strong>: 내가 정한 매매 규칙을 시험하거나, 과거 데이터에 잘 맞는 설정 후보를 자동으로 찾습니다.</li></ol>
      <p>백테스트가 처음이라면 목차의 <strong>백테스트 처음 실행하기</strong>부터 따라 해 보세요. 도움말 검색창에 ‘수수료’, ‘RSI’, ‘후보 없음’처럼 궁금한 내용을 입력해도 됩니다.</p>
      <div class="help-note">도움말을 열어도 실행 중인 계산은 계속됩니다. <strong>닫기</strong> 또는 <kbd>Esc</kbd>로 원래 화면으로 돌아갈 수 있습니다.</div>`},
    {id:'screener', group:'기본 사용', title:'조건검색과 특정 종목 알림', keywords:'EPS PER PBR 시가총액 정렬 우선순위 120주 이평 연속 증가 감소 관심 종목 알림', html:`
      <p>결과표에는 시가총액(원)과 검색에 사용한 지표가 표시됩니다. PER를 먼저 누르고 시가총액을 누르면 PER가 낮은 순으로, PER가 같은 종목끼리는 시가총액이 큰 순으로 표시됩니다. 같은 열을 다시 누르면 그 열의 방향만 바뀝니다. ‘전체 정렬기준 초기화’를 누르면 검색 결과의 원래 순서로 돌아갑니다.</p>
      <p>‘종목 조건검색 · 알림’에서 지표와 기준값을 고른 뒤 ‘종목 검색’을 누르세요. 예를 들어 PER 10배 이하와 종가의 120주 이평 대비 차이 0% 이상을 ‘조건 모두 충족’으로 조합할 수 있습니다. PER가 0 이하이거나 지표가 비어 있으면 해당 조건은 자료 부족으로 처리합니다.</p>
      <p>‘년 연속 증가’와 ‘년 연속 감소’는 현재 기준일과 각 전년도 같은 날짜에 저장된 지표를 차례로 비교합니다. 조회일 자료가 없으면 그 직전 7일 이내의 가장 최근 관측을 사용합니다. 예를 들어 3년 연속 증가에는 서로 다른 네 해의 값이 필요합니다. 사업연도 결산 실적을 비교하려면 별도 공시자료가 필요합니다.</p>
      <p>검색 결과에서 ‘종목 선택’을 누르거나 ‘지켜볼 종목’에 이름·코드를 입력하세요. ‘현재 조건으로 알림 추가’를 누르면 등록 시점을 기준으로 이후 새로 충족할 때만 알립니다. 알림은 이 브라우저에 저장되며 어느 탭을 보고 있어도 사이트가 열린 동안 5분마다 확인합니다. 전체 또는 종목별 ON/OFF가 가능하고, 브라우저 알림은 직접 권한을 허용한 경우에만 표시됩니다.</p>`},
    {id:'investor-portfolio', group:'기본 사용', title:'투자자 포트폴리오 · 기간 순매수', keywords:'개인 외국인 기관 상세 연기금 투신 금융투자 포트폴리오 포폴 전체 종목 순매수 순매도 정렬', html:`
      <p>표 옆 원형 그래프 2개는 순매수·순매도 <strong>금액</strong> 비중입니다. 상위 종목 수 N은 기본 10개이며 1~100개로 지정하고 나머지는 기타로 묶습니다. 순매수는 양수 순매수액 합계, 순매도는 음수 순매수액 절댓값 합계를 각각 분모로 사용합니다. 표 검색·필터·페이지·금액/수량 선택에도 분모는 전체 조회 종목 기준입니다. 범례에서 금액·비율을 확인하세요. 좁은 화면에서는 표 아래에 표시합니다.</p>
      <ol class="help-steps"><li>투자자 포트폴리오 탭에서 개인·외국인·기관 전체 또는 기관 상세를 선택합니다. 기관 상세에서는 연기금·투신 등 원하는 기관을 체크해 합산합니다.</li><li>시작일·종료일과 시장을 정한 뒤 ‘전체 종목 조회’를 누릅니다. 처음에는 수급 자료의 최신 저장일 기준 최근 1년을 제안합니다.</li><li>누적 매수·누적 매도·기간 순매수를 확인합니다. 삼성전자 +100억 원은 해당 기간 매수액이 매도액보다 100억 원 많았다는 뜻이며 실제 보유잔고가 아닙니다.</li><li>순매수·순매도·매수·매도·순매수 절댓값·종목명·종목코드로 정렬하거나 금액/수량을 바꿉니다. 정렬·검색은 모든 결과에 적용하고 화면은 100개씩 표시합니다. ‘차트’ 버튼으로 해당 종목을 열 수 있습니다.</li></ol>
      <p>순매수가 0이어도 매매가 있었던 종목은 포함합니다. 외국인은 기타외국인을 포함합니다. 기관 상세는 선택한 세부 기관만 합산하며 기관합계와 중복하지 않습니다. ETF 수급은 대상이 아닙니다.</p>
      <p>저장된 날짜만 합산합니다. 수집 범위·미수집 안내와 종목별 합산 일수를 확인하세요. 선택 기관에 누락이 있으면 확인된 거래만 합산하고 기관별 누락 일수를 표시합니다. 모든 값이 미확인이면 ‘자료 없음’으로 표시합니다. 기간 이전 보유량을 알 수 없으므로 현재 보유량·평가손익·공매도 잔고는 알 수 없습니다.</p>`},
    {id:'charts', group:'기본 사용', title:'차트와 매매현황 · 간단 사용법', keywords:'종목 추가 보조지표 드래그 swap 이평선 거래량 기관 개인 외국인 오른쪽 아래 5 10 15 20', html:`
      <ol><li>각 차트의 <strong>종목 검색</strong>에 이름 또는 코드를 입력하고 검색 결과를 선택합니다. 주식과 ETF를 같은 검색창에서 찾습니다.</li><li><strong>+ 차트 추가</strong>로 최대 10개를 엽니다. 배치는 자동 또는 1~10열로 선택하고, 제목이나 이동 손잡이를 다른 차트 위로 드래그하면 두 위치가 맞바뀝니다.</li><li><strong>개별 설정</strong>은 해당 차트만 바꿉니다. <strong>전체 공통 설정 → 모든 차트에 적용</strong>은 선택한 항목만 열린 차트에 적용합니다. ‘변경 안 함’은 그대로 둡니다.</li><li>보조지표 버튼으로 이평선·RSI·거래량 등을 켜고 끕니다. 지표 숫자를 수정했다면 <strong>지표 적용</strong>을 누르세요. 여러 지표를 함께 표시할 수 있습니다.</li></ol>
      <p>주식의 <strong>투자자별 매매현황</strong>은 기본 최근 5거래일·수량 기준입니다. 10·15·20거래일, 금액, 매수·매도·순매수와 개인·외국인·기관 상세를 선택할 수 있습니다. 순매수가 음수이면 순매도입니다.</p>
      <p>ETF는 같은 자리에 <strong>구성종목</strong>이 나옵니다. 특정 날짜, 시작·종료 비교, 기간 중 변동 이력을 선택하세요. 행의 <strong>수량·비중 추이</strong>를 펼치면 상세를 봅니다. 변동 이력·추이는 최대 366일 범위입니다.</p>
      <p>표는 <strong>아래 / 오른쪽</strong>으로 옮길 수 있고 경계선 드래그나 슬라이더로 크기를 조절합니다. 차트 제목의 <strong>차트 ON/OFF</strong>는 설정을 유지한 채 본문만 접습니다.</p>`},
    {id:'etf-search', group:'기본 사용', title:'ETF 구성종목 검색 · 간단 사용법', keywords:'and or not 괄호 조건 비중 정렬 최신 ETF 검색', html:`
      <p><strong>ETF 구성종목 검색</strong> 탭에서 원하는 주식의 이름이나 코드를 조합한 뒤 <strong>ETF 검색</strong>을 누르세요. ETF마다 <strong>가장 최근에 저장된 구성</strong>을 사용하므로 결과의 구성 기준일도 확인하세요.</p>
      <div class="help-table"><table><thead><tr><th>조건</th><th>의미와 예시</th></tr></thead><tbody><tr><td>AND</td><td>둘 다 포함: <code>삼성전자 AND SK하이닉스</code></td></tr><tr><td>OR</td><td>하나 이상 포함: <code>삼성전자 OR SK하이닉스</code></td></tr><tr><td>NOT</td><td>해당 종목 제외: <code>005930 AND NOT 005380</code></td></tr><tr><td>괄호</td><td>묶어서 계산: <code>(삼성전자 OR SK하이닉스) AND NOT 현대차</code></td></tr></tbody></table></div>
      <p>계산 순서는 <strong>괄호 → NOT → AND → OR</strong>입니다. 이름은 부분 일치, 코드는 정확히 일치합니다. 공백이 있는 이름은 <code>"SK 하이닉스"</code>처럼 큰따옴표로 묶습니다.</p>
      <p><strong>비중 기준</strong>과 <strong>결과 정렬</strong>로 포함 종목의 비중이 높은 ETF부터 볼 수 있습니다. 합산할 때 같은 구성종목은 중복 계산하지 않습니다. 원하는 결과의 차트 버튼으로 가격을 확인하세요. 기간별 구성 변화는 해당 ETF <strong>차트 안의 구성종목 창</strong>에서 조회합니다.</p>`},
    {id:'profiles', group:'기본 사용', title:'내 설정 저장과 다른 PC로 옮기기', keywords:'프로필 백업 공유 로컬 브라우저 개인정보 저장 복원', html:`
      <p>상단 <strong>내 설정 프로필</strong>은 열린 차트, 보조지표, ETF 검색, 백테스트 종목·전략·탐색 설정을 브라우저에 저장합니다. 이름을 입력하고 <strong>현재 화면을 새 프로필로 저장</strong>하면 용도별로 나눌 수 있습니다.</p>
      <ol><li><strong>설정 코드로 백업 · 다른 PC에서 불러오기 · 공유</strong>를 펼칩니다.</li><li><strong>현재 설정 코드 내보내기 → 코드 복사</strong>로 코드를 별도 파일 등에 보관합니다.</li><li>다른 PC에서 코드를 붙여 넣고 <strong>코드에서 새 프로필 불러오기</strong>를 누릅니다. 기존 프로필은 유지됩니다.</li></ol>
      <p>설정 코드에는 가격 데이터가 없습니다. 다른 PC에도 데이터가 있어야 하며, 데이터 버전이 다르면 백테스트 결과도 달라질 수 있습니다. 결과 파일 저장은 백테스트 도움말의 <strong>저장·공유·내보내기</strong>를 참고하세요.</p>
      <p>로그인 계정 구분이 아니라 브라우저 저장소 구분입니다. 같은 브라우저를 쓰는 사람도 프로필을 볼 수 있습니다. 브라우저 데이터 삭제, 시크릿 모드 종료, 주소·포트 변경에 대비해 코드를 백업하세요. 프로필 전환 시 해당 화면의 백테스트 작업은 취소를 요청합니다.</p>`},
    {id:'bt-start', group:'백테스트', title:'백테스트 처음 실행하기', keywords:'백테스팅 입문 초보 예시 시작 실행 종목 초기 자금 기간', html:`
      <p><strong>백테스트</strong>는 “이 매매 규칙을 과거에 적용했다면?”을 계산하는 실험입니다. 먼저 한 종목으로 실행 순서를 익힌 뒤 여러 종목 비교나 자동 탐색으로 넘어가세요.</p>
      <ol class="help-steps"><li><strong>‘백테스트 · 자동 탐색’ 탭을 엽니다.</strong><p>또는 차트 제목 옆 <strong>백테스트</strong> 버튼을 누릅니다. 차트에서 가져오면 종목과 일간 이평 기간·방식, RSI 기간을 가져옵니다. 표시 중인 모든 보조지표가 자동으로 매매 조건이 되는 것은 아닙니다.</p></li>
      <li><strong>종목 하나를 추가합니다.</strong><p>종목 검색에 이름이나 코드를 입력하고 검색 결과를 클릭하세요. 입력만 해서는 추가되지 않습니다. 종목 이름이 붙은 버튼이 보이면 추가된 것입니다. 그 버튼의 <strong>×</strong>로 제거할 수 있습니다.</p></li>
      <li><strong>시작일·종료일과 초기 모의 자금을 정합니다.</strong><p>신규 기본 기간은 최신 수집 목록일 이전 3년, 자금은 1,000만 원입니다. 기존에 저장한 기간은 유지합니다. 종료일을 오늘로 정해도 오늘까지 데이터가 수집되어 있지 않으면 실행할 수 없습니다. 수집·상장 이력이 짧은 종목은 시작일을 조정하세요.</p></li>
      <li><strong>‘설정 대상’에서 방금 추가한 종목을 선택합니다.</strong><p>매매 전략을 <strong>단순 보유</strong>로 선택하면 지표 입력 없이 첫 실행을 해 볼 수 있습니다. 다음 실험에서는 <strong>단기·장기 이평 교차</strong>, SMA, 일간, 단기 20·장기 60으로 바꿔 동작을 비교해 보세요. 이 숫자는 조작을 익히기 위한 예시이며 최적 설정이라는 뜻은 아닙니다.</p></li>
      <li><strong>비용 설정을 확인합니다.</strong><p>접힌 ‘비용 설정’을 열면 수수료·세금·슬리피지를 입력할 수 있습니다. 모두 0이면 비용이 빠진 실험입니다. 입력법은 <strong>비용과 슬리피지</strong>에서 설명합니다.</p></li>
      <li><strong>‘백테스트 실행’을 누릅니다.</strong><p>진행 상태 아래에 결과가 나오면 해당 종목의 <strong>상세 보기</strong>를 누르세요. 실행 중에는 <strong>실행 취소</strong>로 멈출 수 있습니다. 설정을 바꾸어도 이미 나온 결과가 자동으로 바뀌지는 않으므로 다시 실행해야 합니다.</p></li></ol>
      <div class="help-note">처음에는 <strong>단순 보유 실행 → 이평 교차로 변경 → 다시 실행 → 수익률·낙폭·거래 내역 비교</strong> 순서로 익히면 됩니다. 실패하면 오류 문구를 도움말 검색창에 입력하세요.</div>`},
    {id:'bt-settings', group:'백테스트', title:'종목별 설정과 여러 종목 비교', keywords:'설정 대상 공통 기본 전체 적용 개별 최대 10 포트폴리오 초기자금 날짜 가져오기', html:`
      <p>최대 10개까지 주식·ETF를 섞어 선택할 수 있습니다. <strong>열린 차트 가져오기</strong>는 현재 열려 있는 차트에서 종목과 일부 지표 값을 가져옵니다.</p>
      <div class="help-table"><table><thead><tr><th>조작</th><th>적용 범위</th></tr></thead><tbody><tr><td>설정 대상 → 특정 종목</td><td>그 종목의 전략·이평·RSI 값만 변경합니다.</td></tr><tr><td>설정 대상 → 공통 기본 설정</td><td>앞으로 추가할 종목의 전략 기본값을 바꿉니다. 이미 추가한 종목은 그대로입니다.</td></tr><tr><td>현재 전략을 모든 선택 종목에 적용</td><td>지금 보이는 전략 설정을 선택된 모든 종목에 복사합니다. 이후 각 종목을 따로 바꿀 수 있습니다.</td></tr><tr><td>기간·초기 자금·비용</td><td>선택된 종목에 공통으로 사용합니다.</td></tr></tbody></table></div>
      <p><strong>예:</strong> 두 종목을 같은 SMA 20/60으로 비교하려면 공통 기본 설정에서 값을 입력하고 <strong>현재 전략을 모든 선택 종목에 적용</strong>을 누릅니다. 한 종목만 RSI로 바꾸려면 설정 대상에서 그 종목을 선택한 뒤 전략을 바꿉니다.</p>
      <p>초기 자금 1,000만 원으로 3종목을 실행하면 <strong>각 종목에 1,000만 원씩 따로 넣은 3개의 실험</strong>입니다. 1,000만 원을 세 종목에 나누어 담은 한 계좌의 포트폴리오가 아닙니다.</p>
      <p>기간은 종목 간 공통입니다. 실제로 수집된 시작·종료 거래일이 다르면 일부 종목은 비교 실패로 표시됩니다. 모두 자료가 있는 기간을 선택하세요. 신규 상장 종목은 오래된 종목보다 사용할 수 있는 기간이 짧을 수 있습니다.</p>`},
    {id:'bt-strategies', group:'백테스트', title:'전략·이평선·RSI 입력값 이해하기', keywords:'SMA EMA 이동평균 단기 장기 일간 주간 120주 600일 RSI 매수 매도 상향 하향 교차', html:`
      <h3>매수 조건과 매도 조건 선택하기</h3>
      <p>매수와 매도에서 지표, 기간, 신호 방식을 따로 고릅니다. 예를 들어 매수 조건은 ‘RSI 기준선’에서 14일 RSI가 30 이하일 때로, 매도 조건은 ‘가격·이평 비교’에서 종가가 20일 SMA를 하향 돌파할 때로 설정할 수 있습니다. 매수에만 분할을 켜면 매도 신호는 남은 보유량 전부에 적용됩니다.</p>
      <div class="help-table"><table><thead><tr><th>전략</th><th>진입(매수)</th><th>청산(매도)</th><th>입력값</th></tr></thead><tbody><tr><td>단순 보유</td><td>기간 내 첫 종가에서 주문 생성</td><td>기간 끝까지 보유</td><td>지표 입력 없음</td></tr><tr><td>가격·이평 교차</td><td>종가가 이평선을 상향 교차</td><td>종가가 이평선을 하향 교차</td><td>가격 이평 기간</td></tr><tr><td>단기·장기 이평 교차</td><td>단기선이 장기선을 상향 교차</td><td>단기선이 장기선을 하향 교차</td><td>단기·장기 기간</td></tr><tr><td>RSI 기준선 교차</td><td>RSI가 하단 기준을 상향 교차</td><td>RSI가 상단 기준을 하향 교차</td><td>RSI 기간·하단·상단</td></tr></tbody></table></div>
      <h3>‘교차’는 한쪽에 머무르는 상태와 다릅니다</h3>
      <p>단기선이 장기선보다 이미 높은 상태로 실험을 시작했다면 바로 매수하지 않습니다. 이전 값이 같거나 아래에 있다가 <strong>이번에 위로 넘어간 순간</strong>에 매수 신호가 생깁니다. 아래로 넘어갈 때는 반대입니다.</p>
      <p>RSI 하단을 30으로 정했다면 29 → 31에서 매수 신호가 생깁니다. 단순히 RSI가 30 아래라는 이유로 매수하지 않습니다. 상단이 70이면 71 → 69에서 매도 신호가 생깁니다. 보유 중일 때만 청산합니다.</p>
      <h3>기간과 계산 방식</h3>
      <ul><li><strong>SMA</strong>: 선택한 기간 가격의 단순 평균입니다. <strong>EMA</strong>: 최근 가격에 더 큰 가중치를 주는 평균입니다. 같은 기간이라도 값과 교차 시점이 달라질 수 있습니다.</li><li><strong>일간 20</strong>은 20거래일, <strong>주간 20</strong>은 완료된 20주 기준입니다. 120주 이평은 주간 종가 120개로 계산하므로 일간 600개 평균과 같지 않습니다.</li><li>이평 기간은 1~2,000, 장기 이평은 최소 2입니다. 단기 기간은 장기보다 작아야 합니다. RSI는 일간 기준으로 2~100거래일을 사용합니다. 매수 기준값과 매도 기준값은 각각 0~100에서 정합니다.</li><li>이평과 RSI를 계산하려면 시작일 이전의 준비 데이터가 필요합니다. ‘준비 자료 부족’이면 시작일을 늦추거나 기간을 줄이세요. 주간 120을 고르면 120주 이상의 과거 자료가 필요합니다.</li></ul>
      <p>백테스트 주간 이평은 완료된 주만 사용합니다. 금요일 휴장으로 끝난 주는 다음 관측 거래일에 확인합니다. 차트의 진행 중 주간 값과 신호가 다를 수 있습니다. 각 방향에 지표 하나씩 선택할 수 있습니다.</p>`},
    {id:'bt-costs', group:'백테스트', title:'비용과 슬리피지 입력하기', keywords:'수수료 세금 % 퍼센트 0.015 비용 수익률 매수 매도 슬리피지', html:`
      <p><strong>비용 설정 · 기본 0% (미반영)</strong>을 펼쳐 입력합니다. 모든 값의 단위는 <strong>%</strong>이고 입력 범위는 0~10입니다. <code>0.015</code>는 0.015%이며, <code>1</code>은 1%입니다.</p>
      <div class="help-table"><table><thead><tr><th>항목</th><th>계산에 반영되는 시점</th></tr></thead><tbody><tr><td>매수 수수료</td><td>매수 거래금액에 적용합니다. 수수료까지 포함해 초기 자금 안에서 살 수 있는 가상 보유량을 계산합니다.</td></tr><tr><td>매도 수수료</td><td>매도 거래금액에서 차감합니다.</td></tr><tr><td>매도 세금</td><td>매도 거래금액에서 추가로 차감합니다. 상품·시점별 실제 세율은 자동 적용하지 않습니다.</td></tr><tr><td>슬리피지</td><td>시가보다 불리한 가격에 체결된다고 가정합니다. 매수 가격에는 더하고 매도 가격에서는 뺍니다.</td></tr></tbody></table></div>
      <h3>단위를 익히는 계산 예시</h3>
      <p>거래금액 100만 원에 수수료 0.015%를 입력하면 수수료는 <strong>150원</strong>입니다. 시가 10,000원에 슬리피지 0.1%를 입력하면 매수 가격은 <strong>10,010원</strong>, 매도 가격은 <strong>9,990원</strong>으로 계산합니다. 실제 비용의 권장값이 아닌 입력 단위 설명용 예시입니다.</p>
      <p>모두 0이면 결과에 <strong>비용 미반영</strong>이 표시됩니다. 본인이 비교하려는 비용 가정을 입력하고 전략과 단순 보유에 같은 조건을 적용하세요. 자동 탐색에서도 입력한 비용은 고정됩니다.</p>
      <p>결과의 총비용에는 수수료·매도 세금·슬리피지가 포함됩니다. 비용은 이미 자산 계산에 반영되어 있으므로 표시된 수익에서 총비용을 또 빼지 마세요.</p>`},
    {id:'bt-levels', group:'백테스트', title:'이하·이상 조건, 분할 주문과 공매도', keywords:'이하 이상 종가 RSI 이평 비율 연속 N일 분할매수 분할매도 공매도 상환 정수 현물 매도 거절', html:`
      <p>매매 전략에서 종가 기준값을 선택하거나 RSI·이평 전략의 신호 방식을 <strong>이하·이상 조건</strong>으로 바꾸세요. 종가는 원, RSI는 지표값, 이평 비교는 상대 차이(%)입니다. 매수·매도 방향을 각각 지정할 수 있으며 같은 값도 조건에 포함합니다.</p>
      <p>예를 들어 RSI 매수 기준 30 이하, 분할 매수 3일·20%로 설정합니다. ‘N일마다 한 번’이면 3·6·9번째 종가에, ‘N일째부터 매일’이면 3번째 종가부터 매일 신호를 냅니다. 다음 거래일 시가에 남은 현금의 20%로 매수합니다. 조건이 깨지면 연속 일수를 다시 셉니다. 분할을 끄면 조건 구간의 첫날 한 번 전량 주문합니다.</p>
      <p>분할 매도는 남은 보유량을 기준으로 합니다. 현물 모의는 정수 주로 내림하고 0주 주문과 무보유 매도를 거절합니다. 신호 모드는 무보유 매도를 기록만 합니다. 가상 공매도는 보유분을 먼저 팔고, 무보유 매도 신호로 숏을 열며 이후 매수로 상환합니다. 추가 숏은 순자산 1배까지의 남은 여력, 상환은 남은 숏 수량을 기준으로 계산합니다.</p>
      <p>가상 숏의 대차료와 담보 반대매매는 모형에 포함하지 않습니다. 순자산이 0원 이하가 되면 해당 종가에서 평가를 종료합니다. 매수·매도 주문이 동시에 발생한 날과 신호 전용·거절 주문은 결과의 매매 내역을 펼쳐 확인하세요.</p>`},
    {id:'bt-execution', group:'백테스트', title:'언제 사고팔고, 어떤 가격으로 계산하나요?', keywords:'체결 신호 다음 거래일 시가 종가 미체결 거래정지 공매도 가상 보유량 배당 수정주가', html:`
      <h3>기본 순서: 종가로 판단 → 다음 거래일 시가로 체결</h3>
      <p>거래일 A의 종가가 확정된 뒤 조건이 충족되면 주문을 만들고, 다음 거래일 B의 시가에 비용을 반영해 체결합니다. 같은 날 종가를 미리 알고 그날 시가에 샀다고 계산하지 않습니다. 단순 보유도 첫 기간 내 종가에서 주문을 만들고 다음 거래일 시가에 매수합니다.</p>
      <ul><li>처음에는 현금만 보유합니다. 분할 설정에 따라 가용 현금의 전부 또는 일부로 매수합니다.</li><li>계좌 모의 방식에서 무보유 매도 신호를 기록하거나, 가상 숏을 열거나, 현물 주문을 거절하도록 선택합니다.</li><li>유효한 시가·거래량이 없어 체결할 수 없으면 해당 주문을 취소합니다. 다음 날로 계속 넘기지 않습니다. ‘미체결’ 내역에서 사유를 확인하세요.</li><li>마지막 날 생긴 신호는 다음 거래일이 실험 범위에 없으므로 미체결입니다.</li><li>끝날 때 보유 중인 자산은 마지막 유효 종가로 평가합니다. 강제로 팔지 않으며, 결과에 <strong>미청산 보유분 포함</strong>이 표시됩니다.</li></ul>
      <h3>실제 계좌와 다른 부분</h3>
      <p>주식은 저장된 수정주가, ETF는 저장된 제공 가격을 사용합니다. 현물 모의는 정수 주를 사용하며 신호·공매도 모의는 소수 수량을 허용합니다.</p>
      <p>배당·분배금을 따로 더하거나 재투자하지 않습니다. 제공 가격의 조정 의미까지 완전히 검증된 총수익률도 아닙니다. 실제 거래 가능 잔량이나 장중 경로를 재현하지 않으며, 현재 수집된 종목과 가격 기준의 회고적 실험입니다.</p>
      <p>가격을 임의로 채워 넣지 않습니다. 평가 가격 누락이나 검토가 필요한 이력은 실행 실패로 표시하고, 그 사유를 확인하도록 합니다.</p>`},
    {id:'bt-results', group:'백테스트', title:'결과 숫자와 그래프 읽는 법', keywords:'결과 수익률 CAGR MDD 낙폭 승률 총비용 보유일 청산 거래 월별 단순보유 상세보기 그래프', html:`
      <p>결과 표의 <strong>상세 보기</strong>를 누르면 해당 실험의 세부 결과가 열립니다. 화면 입력을 바꿔도 이전 결과가 자동 재계산되지는 않습니다. 결과에 적힌 기간과 실행 당시 설정을 확인하세요.</p>
      <div class="help-table"><table><thead><tr><th>항목</th><th>뜻</th></tr></thead><tbody><tr><td>수익률</td><td>초기 모의 자금 대비 마지막 평가 자산의 변화율입니다. 미청산 보유분의 평가손익도 포함합니다.</td></tr><tr><td>단순 보유</td><td>같은 가격 기준·기간·비용 가정에서 매수 후 계속 보유했을 때의 비교 결과입니다.</td></tr><tr><td>CAGR</td><td>전체 성과를 연간 복리 수익률로 환산한 값입니다. 이 화면은 1년 미만이면 —로 표시합니다.</td></tr><tr><td>MDD</td><td>실험 중 자산이 이전 최고점에서 가장 크게 하락한 비율입니다. 요약에는 양수 크기로, 낙폭 그래프에는 0 이하로 나타냅니다.</td></tr><tr><td>청산 거래·승률</td><td>롱·숏 잔량이 0이 된 포지션 수와 그중 비용 반영 후 이익인 비율입니다. 청산이 없으면 승률은 —입니다.</td></tr><tr><td>보유일</td><td>평가 거래일 중 종가 기준으로 자산을 보유한 날의 비율입니다.</td></tr><tr><td>총비용</td><td>수수료·매도 세금·슬리피지 합계입니다. 자산에 이미 반영되어 있습니다.</td></tr></tbody></table></div>
      <p><strong>낙폭 예시:</strong> 1,000만 원으로 시작해 1,500만 원까지 올랐다가 1,200만 원으로 내려오면, 그 구간의 최고점 대비 하락은 20%입니다. 시작 금액보다 이익이어도 낙폭이 클 수 있습니다.</p>
      <h3>그래프와 상세 내역</h3>
      <ul><li><strong>모의 자산:</strong> 초록색은 전략, 회색은 단순 보유입니다. 같은 기간에 어떻게 달라졌는지 봅니다.</li><li><strong>낙폭:</strong> 이전 최고점에서 얼마나 내려왔는지 보여줍니다. 0에 가까울수록 그 시점의 낙폭이 작습니다.</li><li><strong>가격과 체결 시점:</strong> 빨강 점은 매수, 파랑 점은 매도 시점입니다. 점은 그날 종가 선 위에 표시되므로 실제 모의 체결 가격은 거래 내역에서 확인하세요.</li><li><strong>월별 성과 · 매매 내역 · 미체결:</strong> 펼쳐서 월별 수익률, 신호일과 체결일, 비용, 미체결 사유를 확인합니다. 월별 수익률을 단순 합산한 값은 전체 수익률과 같지 않습니다.</li></ul>
      <p>승률만 높다고 전체 수익률이 높은 것은 아닙니다. 거래 수, 비용, 낙폭과 비교선도 함께 확인하세요. 청산 거래가 0건이어도 매수 후 아직 보유 중이면 자산과 수익률은 움직일 수 있습니다.</p>`},
    {id:'bt-optimize', group:'자동 탐색', title:'자동 탐색 처음 실행하기', keywords:'머신러닝 ML Optuna TPE AI 최적화 과적합 자동탐색 후보 200 5', html:`
      <p><strong>자동 탐색</strong>은 선택한 종목의 과거 구간에 성과가 좋았던 전략 설정을 여러 번 시험해 찾아줍니다. 예를 들어 이평 기간을 바꿔가며 백테스트하고 다음에 시도할 값을 정합니다. 브라우저용 TPE 탐색기를 사용합니다. 동일한 가격·설정·시드·탐색기 버전에서 후보를 재현할 수 있습니다.</p>
      <ol class="help-steps"><li><strong>선택 종목을 하나만 남깁니다.</strong><p>다른 종목 버튼의 ×를 눌러 제거하세요. 일반 백테스트는 10개까지 되지만 자동 탐색은 한 종목씩 실행합니다.</p></li><li><strong>설정 대상에서 그 종목을 선택하고 전략을 정합니다.</strong><p>‘가격·이평 교차’, ‘단기·장기 이평 교차’, ‘RSI 기준선 교차’ 중 고르세요. 단순 보유는 바꿔 볼 지표 값이 없어 탐색할 수 없습니다. 이평 방식(SMA/EMA)과 일간/주간 기준은 탐색 중 고정됩니다.</p></li><li><strong>‘과거 맞춤 자동 탐색 설정’을 펼칩니다.</strong><p>처음에는 기본 <strong>앞 70% 탐색 · 뒤 30% 평가</strong>, 200회, 후보 5개로 동작을 확인할 수 있습니다. 최소 청산 거래 5건을 만족하지 못하는 후보는 제외됩니다.</p></li><li><strong>전략에 해당하는 탐색 범위를 정합니다.</strong><p>두 이평 전략은 단기·장기, 가격 이평은 가격 이평 기간, RSI는 기간·하단·상단을 탐색합니다. 선택하지 않은 전략의 범위는 성과 탐색에 사용하지 않지만 범위 입력 자체는 올바르게 유지하세요.</p></li><li><strong>‘설정 후보 자동 탐색’을 누릅니다.</strong><p>진행률과 탐색 중 최고 성과를 표시합니다. 이 중간 숫자는 탐색 구간 성과이며 평가 성과가 아닙니다. 필요하면 ‘실행 취소’를 누르세요.</p></li><li><strong>후보의 ‘상세·적용’을 누릅니다.</strong><p>탐색 구간과 미사용 평가 구간의 수익률·낙폭·단순 보유 결과를 나란히 확인합니다. 손실인 평가 결과도 그대로 표시합니다.</p></li></ol>
      <p>목표는 <strong>비용 차감 후 탐색 구간 총수익률 최대화</strong>입니다. 탐색 구간 성과로 순위를 정한 후 별도 평가를 하며, 평가 성과가 좋다는 이유로 순위를 다시 정하지 않습니다.</p>`},
    {id:'bt-search-settings', group:'자동 탐색', title:'탐색 범위·횟수·평가 기간 설정', keywords:'70 30 전체기간 난수시드 횟수 50 1000 후보 3 10 최소청산 최대낙폭 범위 종료일', html:`
      <h3>실행 설정과 추천값</h3><p>‘자동 탐색 실행 설정’에는 실제 종목의 개별 전략과 변경 범위가 표시됩니다. 공통 기본 설정과 다르면 안내를 확인하세요. ‘현재 전략 추천 범위·기간 적용’ 버튼은 일간 이평·RSI에 최근 3년, 주간 이평에 최근 10년을 제안합니다. 일간 이평 교차는 단기 3~15·장기 20~60, 주간은 단기 4~20·장기 26~120주, 가격 이평은 일간 5~60·주간 4~120주입니다. RSI는 기간 5~30·하단 15~40·상단 60~85입니다.</p><p>버튼을 누를 때만 시작일·해당 탐색 범위를 변경하고 지정한 탐색 종료일을 해제합니다. 최소 거래 수·낙폭 한도·비용·기간 분리 방식은 유지합니다. 추천값은 후보나 수익을 보장하지 않습니다. 상장·수집 이력이 짧으면 시작일을 직접 조정하세요. 기존 저장 설정은 유지됩니다.</p>
      <div class="help-table"><table><thead><tr><th>입력</th><th>설명</th></tr></thead><tbody><tr><td>앞 70% 탐색 · 뒤 30% 평가</td><td>관측 거래일을 시간순으로 나눕니다. 앞 구간에서 설정을 찾고 뒤 구간은 결과 확인에만 사용합니다.</td></tr><tr><td>탐색 종료일(선택)</td><td>직접 경계를 정하고 싶을 때 입력합니다. 해당 날짜까지 탐색, 그 다음 관측 거래일부터 평가합니다. 비워 두면 70/30으로 나눕니다.</td></tr><tr><td>전체 기간 적합 실험</td><td>선택 기간 전체에서 설정을 찾습니다. 별도의 미사용 평가 구간은 없고 탐색 종료일도 사용하지 않습니다.</td></tr><tr><td>탐색 횟수</td><td>시험할 설정 수입니다. 기본 200회, 50~1,000회입니다. 횟수가 늘면 시간이 늘며 성과 개선이 보장되지는 않습니다.</td></tr><tr><td>후보 수</td><td>화면에 남길 후보 수입니다. 기본 5개, 3~10개를 지정합니다. 조건과 중복 제거를 통과한 후보가 적으면 더 적게 나옵니다.</td></tr><tr><td>난수 시드</td><td>탐색의 무작위 시작을 정하는 번호입니다. 기본 42입니다. 데이터·설정·프로그램 버전도 같아야 같은 결과를 비교할 수 있습니다.</td></tr><tr><td>최소 청산 거래 수</td><td>탐색 구간에서 매수→매도가 완료된 최소 횟수입니다. 기본 5건. 마지막 보유 중인 거래는 청산 횟수에 포함하지 않습니다.</td></tr><tr><td>최대 낙폭 한도(%)</td><td>탐색 구간 MDD가 이 값보다 큰 후보를 제외합니다. 기본 100입니다. 낮추면 조건이 엄격해집니다.</td></tr></tbody></table></div>
      <h3>범위 입력 예시</h3>
      <p>단기 <strong>5~30</strong>, 장기 <strong>40~120</strong>이면 그 사이의 정수 기간을 시험합니다. 단기의 최댓값은 장기의 최솟값보다 작아야 합니다. RSI 하단·상단 범위도 같은 방식으로 겹치지 않게 입력합니다. 주간 기준에서 120은 120거래일이 아니라 120주입니다.</p>
      <p>범위가 넓어도 모든 조합을 빠짐없이 계산하는 것은 아닙니다. 정해진 횟수 안에서 이전 결과를 참고해 다음 설정을 선택합니다. 거래가 너무 적거나 준비 자료가 부족한 설정은 제외 사유와 함께 집계됩니다.</p>
      <div class="help-note">탐색 구간과 평가 구간은 각각 같은 초기 자금의 현금 상태로 새로 시작합니다. 탐색 구간에서 들고 있던 자산을 평가 구간에 그대로 넘기지 않습니다. 평가 지표 준비에는 그 시점 이전의 가격만 사용합니다.</div>`},
    {id:'bt-candidates', group:'자동 탐색', title:'후보를 비교하고 설정으로 가져오기', keywords:'후보 상세 적용 차트 확인 복사 민감도 과적합 미사용 구간 순위 손실 재현', html:`
      <p>‘탐색 진단’에서 서로 다른 설정 수, 거래가 없었던 시도 수, 실제 청산 횟수 범위와 제외 사유를 확인하세요. 청산은 매수 후 매도까지 완료한 거래입니다. 부족하면 기간을 늘리거나 탐색 범위를 조정할 수 있습니다. 최소 거래 수를 0으로 낮추면 거래 없는 0% 설정도 통과할 수 있습니다. 조건은 자동으로 완화되지 않습니다.</p><p>‘같은 구간 성과 비교’에는 후보·입력한 종목 설정·단순 보유의 수익률, MDD, 청산 횟수를 표시합니다. 탐색 수익·평가 손실과 평가 수익률이 비교 전략보다 낮은 경우를 안내합니다. 후보가 없어도 기존 설정과 단순 보유의 비교는 볼 수 있습니다.</p>
      <p>후보 표는 <strong>탐색 구간 성과 순서</strong>입니다. ‘상세·적용’에서 탐색·평가 기간의 곡선과 매매 내역, 단순 보유 성과를 확인하세요. 구간 길이가 다른 누적 수익률 두 개의 차이만으로 과적합 정도를 확정할 수는 없습니다.</p>
      <ul><li><strong>이 설정 적용:</strong> 후보의 전략 값을 현재 입력란과 선택 종목에 넣습니다. 자동으로 새 백테스트를 실행하지 않습니다. 기간·비용을 확인하고 ‘백테스트 실행’을 누르세요.</li><li><strong>차트에서 확인:</strong> 매수 조건 또는 매도 조건 버튼을 누르면 해당 종목의 차트에 선택한 쪽의 지표를 표시합니다. 실제 백테스트 체결 내역은 결과 창에서 확인합니다. 차트가 이미 10개라면 먼저 하나를 닫으세요.</li><li><strong>전략 코드 만들기:</strong> 후보 설정과 탐색 정보가 담긴 코드를 생성하고 선택합니다. <kbd>Ctrl+C</kbd>로 복사해 보관할 수 있습니다.</li><li><strong>인접 설정:</strong> 첫 번째 탐색 변수 값을 ±1 바꾸었을 때의 탐색 성과입니다. 작은 변화에 결과가 크게 바뀌는지 살펴보는 참고 값입니다.</li></ul>
      <p>같은 체결 내역 또는 체결 시점이 거의 같은 후보는 중복 제거합니다. 후보 수를 5개로 요청해도 서로 다른 후보가 3개뿐이면 3개만 나올 수 있습니다.</p>
      <h3>탐색 결과를 수동으로 재현하려면</h3>
      <p>‘이 설정 적용’ 후 <strong>탐색 구간에 표시된 시작일·종료일</strong>과 같은 기간으로 맞추고 비용도 동일하게 둔 뒤 실행하세요. 전체 기간으로 실행하면 탐색 구간 결과와 다를 수 있습니다. 새로 수집한 가격의 버전이 바뀐 경우에도 차이가 생길 수 있습니다.</p>
      <h3>과적합을 읽는 방법</h3>
      <p>과적합은 과거 자료의 우연한 특징까지 맞춰서 다른 구간에서는 성과가 떨어지는 현상입니다. 탐색 성과가 좋아도 평가 구간에서는 손실일 수 있습니다. 평가 결과를 본 뒤 범위를 여러 번 바꾸면 그 구간도 사실상 설정 선택에 사용한 셈이므로, 새로운 기간에서도 따로 확인해야 합니다.</p>
      <p>이 화면은 미래 수익을 보장하거나 과적합 확률을 계산하지 않습니다. ‘전체 기간 적합 실험’은 과거 전체에 맞춘 예시를 보는 용도이며 독립 평가 결과가 없습니다.</p>`},
    {id:'bt-save', group:'저장·문제 해결', title:'백테스트 저장·공유·내보내기', keywords:'JSON CSV 설정코드 복사 파일 저장 불러오기 개인 사용자별 로컬 CPU GPU 서버 만료 결과', html:`
      <div class="help-table"><table><thead><tr><th>기능</th><th>무엇을 보관하나요?</th></tr></thead><tbody><tr><td>상단 내 설정 프로필</td><td>차트와 함께 백테스트 종목·전략·탐색 입력값을 브라우저에 저장합니다. 큰 실행 결과는 자동 누적 저장하지 않습니다.</td></tr><tr><td>전략 설정 코드 · 백업 / 불러오기</td><td>백테스트 설정만 코드로 만들거나 복원합니다. 코드를 별도로 복사해 보관하세요. 불러오기만으로 실행되지는 않습니다.</td></tr><tr><td>결과 JSON 저장</td><td>실행 설정, 가격 데이터 버전 정보, 성과·곡선·거래 내역을 파일로 저장합니다. 자동 탐색은 후보·탐색 정보도 포함합니다.</td></tr><tr><td>매매 내역 CSV 저장</td><td>스프레드시트 등에서 볼 수 있는 거래 목록입니다. 자동 탐색은 후보별 탐색·평가 구간을 구분합니다.</td></tr></tbody></table></div>
      <ol><li>백테스트 화면 하단의 <strong>전략 설정 코드 · 백업 / 불러오기</strong>를 펼칩니다.</li><li><strong>설정 코드 만들기</strong>를 눌러 나온 코드를 복사합니다. 자동 탐색 후보는 후보 상세의 <strong>전략 코드 만들기</strong>를 사용합니다.</li><li>다른 PC나 나중에 사용할 때 코드를 입력란에 붙여 넣고 <strong>설정 불러오기</strong>를 누릅니다.</li><li>종목·기간·전략을 확인한 뒤 실행합니다. 일반 설정 내보내기는 수동 백테스트 실행용이며 탐색 입력값도 함께 보관합니다.</li></ol>
      <p><strong>결과 JSON 파일은 설정 코드와 다른 형식</strong>입니다. 화면의 ‘설정 불러오기’에는 설정 코드로 만든 내용을 넣으세요. 가격 데이터는 코드에 포함되지 않으므로 다른 PC에도 별도로 있어야 합니다.</p>
      <p>가격 자료를 받아 이 브라우저의 백그라운드 작업자에서 계산합니다. 전략·비용·탐색 결과는 탭 안에서 처리합니다. 결과를 보관하려면 새로고침 전에 JSON 또는 CSV로 저장하세요.</p>
      <p>‘실행 취소’를 누르거나 탭을 닫거나 프로필을 전환하면 이 탭의 계산이 종료됩니다. 다른 사용자는 자신의 기기에서 독립적으로 실행합니다.</p>`},
    {id:'bt-trouble', group:'저장·문제 해결', title:'결과가 없거나 오류가 날 때', keywords:'오류 실패 없음 후보없음 0건 준비자료 부족 가격 누락 기준일 기간 서버 연결 느림 취소 업데이트', html:`
      <div class="help-table"><table><thead><tr><th>보이는 현상</th><th>확인할 내용</th></tr></thead><tbody>
      <tr><td>종목이 추가되지 않음</td><td>검색어 입력 후 검색 결과를 클릭했는지 확인하세요. 수집되지 않은 종목은 검색되지 않을 수 있습니다.</td></tr>
      <tr><td>설정을 바꿨는데 결과가 같음</td><td>‘설정 대상’이 실제 선택 종목인지 확인하세요. 공통 기본값만 바꿨다면 ‘현재 전략을 모든 선택 종목에 적용’이 필요합니다. 이후 다시 실행하세요.</td></tr>
      <tr><td>거래가 0건</td><td>기간 중 교차가 있었는지 확인하세요. 이미 기준선 위에서 시작했다고 바로 사지는 않습니다. ‘청산 거래 0’은 매수 후 아직 보유 중인 경우도 포함하므로 매매 내역을 펼쳐 보세요.</td></tr>
      <tr><td>지표 준비 자료 부족</td><td>시작일 이전에 긴 이평·RSI를 계산할 자료가 부족합니다. 시작일을 늦추거나 지표 기간을 줄이세요. 일간·주간 단위도 확인하세요.</td></tr>
      <tr><td>종료일까지 가격 자료가 없음</td><td>오늘 날짜가 아니라 실제 최신 수집일을 확인하세요. 기간을 수집 범위로 맞추거나 가격 데이터를 갱신하세요.</td></tr>
      <tr><td>가격 이력·원주가 참조·상장 구간 검토 필요</td><td>수집 자료에 미해결 품질 문제가 있어 실행을 막은 것입니다. 수집·검토를 해결해야 합니다. 오류를 무시하고 정상 가격처럼 계산하지 않습니다.</td></tr>
      <tr><td>다른 종목과 실제 평가 기간이 다름</td><td>상장일이나 수집 범위가 다를 수 있습니다. 모든 종목에 자료가 있는 공통 기간으로 맞추세요.</td></tr>
      <tr><td>자동 탐색은 한 종목씩 실행</td><td>선택된 종목 버튼의 ×를 눌러 하나만 남기세요. ‘설정 대상’에서 하나를 골랐다고 다른 선택 종목이 제거되지는 않습니다.</td></tr>
      <tr><td>단순 보유에는 탐색할 매개변수 없음</td><td>실제 종목의 전략을 이평 또는 RSI로 변경하세요.</td></tr>
      <tr><td>탐색 범위가 겹침</td><td>단기 최댓값 &lt; 장기 최솟값, RSI 하단 최댓값 &lt; 상단 최솟값이어야 합니다. 숨겨진 전략값을 포함해 범위 입력을 확인하세요.</td></tr>
      <tr><td>후보가 없거나 요청 수보다 적음</td><td>결과의 제외 사유에서 최소 청산 거래 수·낙폭 한도·준비 자료 부족을 확인하세요. 조건을 바꿀 수 있지만 후보가 나오도록 완화한 사실도 함께 고려하세요. 중복 제거로 개수가 줄어들 수도 있습니다.</td></tr>
      <tr><td>평가 수익률이 — 또는 평가 불가</td><td>전체 기간 적합 실험이면 평가 구간이 없습니다. 구간 분리 모드의 평가 불가는 후보 상세의 오류 사유를 확인하세요.</td></tr>
      <tr><td>승률·CAGR이 —</td><td>청산 거래가 없거나 기간이 1년 미만이면 해당 지표를 계산하지 않습니다. 0%라는 뜻은 아닙니다.</td></tr>
      <tr><td>진행이 오래 걸림</td><td>PC 성능·기간·횟수에 따라 시간이 걸립니다. 기존 작업을 완료하거나 취소하고, 필요하면 탐색 횟수를 줄이세요. 새로고침 전에 저장할 결과가 있는지 확인하세요.</td></tr>
      <tr><td>가격 자료를 불러오지 못함</td><td>가격 차트가 열리는지 확인하세요. 로컬 화면이라면 가격 탐색기 서버를 실행하고 다시 조회하세요.</td></tr>
      <tr><td>업데이트한 버튼이 보이지 않음</td><td>브라우저에서 Ctrl+F5로 새로고침하세요. 결과가 필요하면 먼저 파일로 저장하세요.</td></tr>
      </tbody></table></div>`}
  ];

  const dialog = document.createElement('dialog');
  dialog.id='viewer-help';dialog.setAttribute('aria-labelledby','help-title');
  dialog.innerHTML=`<div class="help-header"><div><span class="help-kicker">사용 가이드</span><h2 id="help-title">도움말</h2></div><button id="help-close" type="button" aria-label="도움말 닫기">닫기 <span aria-hidden="true">×</span></button></div><div class="help-search"><label for="help-search">도움말 검색</label><div><input id="help-search" type="search" placeholder="예: 처음 실행, 수수료, 후보 없음" autocomplete="off"><button id="help-reset" type="button">검색 초기화</button></div><p id="help-count" role="status" aria-live="polite"></p></div><div class="help-layout"><nav id="help-topics" aria-label="도움말 목차"></nav><article id="help-article" aria-labelledby="help-article-title" tabindex="0"></article></div>`;
  document.body.append(dialog);
  const $=id=>document.getElementById(id), norm=x=>x.normalize('NFKC').toLowerCase().replace(/\s+/g,'');
  for(const topic of topics){const text=document.createElement('div');text.innerHTML=topic.html;topic.search=norm(topic.title+topic.group+topic.keywords+text.textContent);}
  let current='overview', opener=null, oldOverflow='';
  function show(id,focus=false){
    const topic=topics.find(t=>t.id===id)||topics[0];current=topic.id;
    const title=document.createElement('h2');title.id='help-article-title';title.tabIndex=-1;title.textContent=topic.title;
    const content=document.createElement('div');content.className='help-copy';content.innerHTML=topic.html;
    $('help-article').replaceChildren(title,content);$('help-article').scrollTop=0;
    for(const button of $('help-topics').querySelectorAll('button')){if(button.dataset.topic===current)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');}
    if(focus)title.focus({preventScroll:true});
  }
  function filter(focus=false){
    const query=norm($('help-search').value),matches=topics.filter(t=>!query||t.search.includes(query));
    $('help-topics').replaceChildren();let group='';
    for(const topic of matches){if(topic.group!==group){const label=document.createElement('p');label.className='help-group';label.textContent=topic.group;$('help-topics').append(label);group=topic.group;}const b=document.createElement('button');b.type='button';b.textContent=topic.title;b.dataset.topic=topic.id;b.onclick=()=>show(topic.id,true);$('help-topics').append(b);}
    $('help-count').textContent=query?`${matches.length}개 설명을 찾았습니다.`:'목차를 선택하면 설명을 볼 수 있습니다.';
    if(matches.length)show(matches.some(t=>t.id===current)?current:matches[0].id,focus);
    else {const p=document.createElement('p');p.className='help-empty';p.textContent='일치하는 설명이 없습니다. 더 짧은 검색어나 다른 용어를 입력하거나 검색을 초기화하세요.';$('help-article').replaceChildren(p);}
  }
  function open(topic,source){
    if(!dialog.open){opener=source||document.activeElement;oldOverflow=document.body.style.overflow;document.body.style.overflow='hidden';if(dialog.showModal)dialog.showModal();else {dialog.setAttribute('open','');dialog.setAttribute('aria-modal','true');}}
    current=topic==='auto'?(!document.getElementById('view-screener').hidden?'screener':!document.getElementById('view-investor-portfolio').hidden?'investor-portfolio':!document.getElementById('view-backtest').hidden?'bt-start':!document.getElementById('view-etf-search').hidden?'etf-search':'overview'):topic;
    $('help-search').value='';filter();$('help-close').focus({preventScroll:true});
  }
  function finish(){document.body.style.overflow=oldOverflow;if(opener?.isConnected)opener.focus({preventScroll:true});opener=null;}
  function close(){if(!dialog.open)return;if(dialog.close)dialog.close();else dialog.removeAttribute('open');finish();}
  $('help-close').onclick=close;dialog.addEventListener('close',()=>{if(!dialog.open&&opener)finish();});dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();close();return;}if(event.key!=='Tab')return;const nodes=[...dialog.querySelectorAll('button,input,[tabindex="0"]')].filter(n=>!n.disabled&&!n.hidden);const first=nodes[0],last=nodes.at(-1);if(event.shiftKey&&(document.activeElement===first||document.activeElement.id==='help-article-title')){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}});
  $('help-search').addEventListener('input',()=>filter());$('help-reset').onclick=()=>{$('help-search').value='';filter();$('help-search').focus();};
  document.addEventListener('click',event=>{const button=event.target.closest('[data-help-topic]');if(button)open(button.dataset.helpTopic,button);});
  function addButton(parent,topic,text){if(!parent)return;const button=document.createElement('button');button.type='button';button.className='help-context';button.dataset.helpTopic=topic;button.textContent=text;button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','viewer-help');parent.append(button);}
  addButton(document.querySelector('.workspace-heading > div'),'charts','차트 도움말');
  addButton(document.querySelector('#view-etf-search h2'),'etf-search','검색 도움말');
  addButton(document.querySelector('#view-screener h2'),'screener','사용법');
  addButton(document.querySelector('#view-investor-portfolio h2'),'investor-portfolio','사용법');
  const bt=document.querySelector('#view-backtest .bt-heading');if(bt){const actions=document.createElement('div');actions.className='help-context-actions';addButton(actions,'bt-start','백테스트 처음 실행하기');addButton(actions,'bt-optimize','자동 탐색 도움말');bt.append(actions);}
})();
