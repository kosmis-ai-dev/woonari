# Woonari 프로젝트 작업 규칙

이 저장소는 다른 프로젝트와 별개다. API·대시보드·GitHub·AWS·AI 설정을 혼용하지 않는다.

## 독립 실행·계정

- 공식 진입점은 저장소 루트의 `./woonari`다. 로컬 실행/종료/상태는 `./woonari start|stop|status`로 관리한다.
- API/Swagger는 `127.0.0.1:9090` 고정, 전용 보드는 `127.0.0.1:18101`이다. 다른 프로젝트의 8000/4800 서버나 공용 허브를 이 프로젝트로 안내하거나 종료하지 않는다.
- API 실행 설정·키는 사용자 지시(CR-025)에 따라 `python_api/.env`에서 읽는다. Git·배포 패키지에는 포함하지 않고 권한600을 유지한다. 관리용 계정·토큰·캐시·로그는 `.local/woonari/`에 둔다. 전역 설정과 다른 프로젝트의 파일을 변경하지 않는다.
- Git은 `./woonari git ...`, GitHub 인증은 `./woonari gh ...`를 사용한다. 작업 사본은 `.publish/woonari`, 승인된 origin은 `https://github.com/kosmis-ai-dev/woonari.git`이다.
- 전용 GitHub 로그인명과 커밋 작성자가 미지정이면 추정하거나 공용 Git/SSH/Keychain 계정으로 대체하지 않는다. 기존의 다른 계정 인증을 재사용하지 않는다.
- AWS CLI는 `./woonari aws ...`를 사용한다. 신규 12자리 계정 ID와 전용 `woonari` 프로필의 실제 계정 일치 확인이 필요하다. 기존 계정·default 프로필·환경 키·공유 `~/.aws`로 대체하지 않는다. 승인된 Bedrock 장기 키 모드는 고정한 HTTPS 엔드포인트를 직접 호출한다.
- 사용자 승인에 따라 AI의 장기 키 발급 계정은 DB·Secrets Manager용 Woonari AWS 계정과 별도로 사용한다. `BEDROCK_ACCOUNT_ID`에 고정한 AI 계정은 해당 키의 인증된 추론 프로필 응답으로 검증한다. AI 설정을 바꿀 때 기존 AWS 프로필·DB 계정을 변경하지 않는다.
- AI 제공자·모델·인증모드·일일한도와 `AWS_BEARER_TOKEN_BEDROCK`는 Python Settings에서 읽는다. `BEDROCK_AUTH_MODE=api_key`일 때 고정 HTTPS 추론 프로필 응답의 실제 AI 계정을 검증한 뒤 모델 전송 직전에만 한도를 예약한다. 공식 실행기는 상속된 앱 환경변수를 제거하며, Python 직접 실행은 전용 프로세스 환경변수 또는 절대경로 `WOONARI_ENV_FILE`을 사용할 수 있다. 기존 `.local` 파일은 이관 원본으로 보존하며 Python `.env`가 없는 기존 실행에만 호환한다.
- AI 모델 전송은 CR-028의 DynamoDB 공유 원장으로 한국시간 일일 시도 한도(최대100)를 공유한다. 기존 `WOONARI_STATE_DIR/ai/usage.sqlite3`와 마커는 이관 원본으로 보존하고 로컬 상태 경로는 `.local/woonari`를 유지한다. 기록 삭제·초기화로 한도를 우회하거나 자동 재시도로 호출을 늘리지 않는다. 키·프롬프트·사용자 식별자를 사용량 기록에 넣지 않는다.
- 서비스 DB는 Python Settings의 `WOONARI_DB_BACKEND=mysql` 및 `WOONARI_DB_*`로 명시한다. 만세력·판정자료·인증 저장소는 같은 `woonari` DB에 TLS로 연결하고 시작 시 인증 스키마를 읽기 전용 검증한다. 운영은 명시적인 MySQL·전용 영속 상태 경로가 필수이며 실패 시 SQLite로 대체하지 않는다. 기존 Secrets Manager/전용 AWS CLI는 관리·명시적 설정 이관용으로 보존한다.
- 실제 계정이 미확인이라면 인증 연결을 완료했다고 보고하지 않는다. 비밀번호·토큰·액세스 키를 채팅/명령 인자/로그/소스에 기록하지 않는다.
- 원본 ASP의 연결 정보는 과거 참조 자료다. 신규 프로젝트의 실제 DB·AWS 인증으로 사용하지 않는다.
- 소셜 로그인 앱 설정은 Python Settings의 매체별 Client ID·secret과 `AUTH_PUBLIC_BASE_URL`을 읽는다. CR-041에 따라 운영은 완전히 설정된 제공자 한 곳 이상과 공개 HTTPS 주소를 검증하며, 사용자가 선택한 네이버만 우선 배포한다. 카카오·구글 미설정은 비활성화하고 불완전한 키 쌍은 거부한다. 인증 데이터는 전용 `woonari_auth_*` 7개 표에 저장하고 과거 회원을 이관하지 않는다. 제공자 토큰을 저장하지 않고 자체 세션 토큰은 해시만 저장한다. 회원 사주 정보는 Bearer 토큰의 본인에게만 연결하며 생년월일·시각·성별·달력·윤달 원입력을 보존한다. 실제 제공자 로그인을 확인하지 않았으면 연결 완료로 보고하지 않는다.
- 세부 실행 절차는 `docs/isolated-environment.md`를 따른다.

## Python API 작업본

- 활성 실행·개발 코드는 `python_api/`다. ASP·IIS·COM과 원본 ASP 파일 읽기에 의존하지 않는다.
- 원본은 `.local/woonari/archive/`에 비공개 보관하며 Git·배포 사본에 복사하지 않는다. 문서의 ASP 경로·줄 번호는 출처 기록이다.
- 서비스별 Python 모듈은 개발용 `app.service_engine.service_catalog()`의 `python_module`로 확인한다. 공개 `GET /v1/un-services`는 호출 경로와 입력 안내만 반환한다. 정적 규칙은 `python_api/app/data/`에 포함한다.
- CR-018 사용자 승인(2026-11-24)에 따라 연간 운세 본문은 만세력/기존 사주와 대상 연도 근거를 AI가 해석한다. 연간 운세 DB·별점·점수·부적은 사용하지 않으며 기존 ASP 연간 결과 재현과 구분한다. 다른 미확보 판정 DB·누락 원본을 AI나 일반 운세 라이브러리로 대체하지 않는다. 부분 계산·자료 진단과 해석 준비 상태를 구분한다.
- CR-019(2026-11-25)에 따라 DLL/COM 의존 운세11종과 실행없는 관련 메뉴4개를 활성 서비스에서 제거한다. 삭제한 직업 `career` kind·입력·호출 경로를 재노출하지 않는다. frozen 출처자료와 비공개 원본/DB는 보존하며, 일일·연간 본문의 직장 관련 해석처럼 DLL을 사용하지 않는 항목은 유지한다.
- 개발·검증·출처 관리 절차는 `docs/python-only.md`와 `python_api/docs/source-rules.md`를 따른다.

## 프론트 작업본

- CR-052에 따라 화면 개편 시 기존 분홍/펄/로즈/샴페인과 회원 틸 강조색을 유지하고 글씨만 조금 더 진하게 한다. 배경·카드를 임의의 새 녹색/아이보리 테마로 바꾸지 않는다. 활성 사주 생일 입력은 연도4자리/월·일각1~2자리의 독립 숫자 필드이며 기존 year/month/day 저장값과 시각콜론/모름·남자/양력 기본은 보존한다.

- CR-051 사용자 배포 지시에 따라 CR-050 개편 모의 화면을 2026-12-10 기존 woonari.com/www의 S3·CloudFront에 공개했다. 기본 모의 모드를 유지하며 실제 API/OAuth/PG/AI·DB 설정은 변경하지 않았다. 배포는 공식 `./woonari front deploy|status`와 전용 기록을 사용하고 기존 리소스·해시파일/버전은 보존한다. 과거 CR의 로컬 한정 범위는 해당 구현 당시 기록이며 이번 후속 지시로 정적 공개만 확장했다.

- CR-050의 현재 화면 개발은 마스코트 인트로→가입/로그인→필수 사주 입력/선택→운세 목록→개별 운세1,100원 모의구매→보관함/아리머니 상담 흐름이다. 생일/시각 숫자키보드·시분 자동콜론·시각모름(null), 남자/양력 기본 라디오를 제공한다. 이 신규 체험 흐름의 선택 사주·구매본문 스냅샷·잔액·상담 내역은 재방문 시 보존하도록 전용 mock localStorage에 저장할 수 있다. 실제 인증토큰·API·PG과금·AI·DB 연동은 하지 않는다. 사용자가 임시 화면 기준으로 상담답변1회100아리,1,000/3,000/5,000아리 충전을 승인했다. 기존 실제 API모드/서버 인증은 유지하고 실제 청구가 아님을 결제 화면에서 명시한다.

- CR-048에 따라 화면 개발 완료 전 프론트 기본 실행·빌드는 모의데이터 모드다. 로그인·개인/가족 사주 등록·수정·선택·만세력·오행·15종 운세를 실제 API/DB/OAuth/AI 없이 확인한다. CR-049에 따라 별도 화면 미리보기 안내·바로가기·복원 패널 없이 전체 화면 흐름에서 개발한다. 기존 호환 모의 클라이언트의 sessionStorage는 보존하고 신규 CR-050 흐름은 위 전용 localStorage 정책을 따른다. 기존 실제 API 연결 화면은 명시적인 `VITE_WOONARI_DATA_MODE=api` 실행/빌드 설정으로 선택한다. 아래 실제 API 인증·개인정보 정책은 API 모드에 계속 적용하고 서버의 인증을 우회하지 않는다. 새 구매/상담 UI의 실제 API 연결은 이후 별도 구현한다. 이번 변경은 로컬 구현·검증과 전용 main 게시까지이며 운영 배포는 포함하지 않는다.

- CR-041에 따라 모든 운세·사주 계산은 회원 세션을 필수 검증한다. 쿠키 계산은 고정 Origin·CSRF·본문 해시를 사용하며 선택 API 키가 로그인을 대신하지 않는다. 인증 비활성에서 계산을 열지 않는다. 공개 목록·문서·상태·OAuth 경로는 유지한다. 운세 POST를 오류/만료/시간초과 뒤 자동 재전송하지 않는다.
- 사주 입력은 저장된 본인·가족·지인 선택과 명시적 직접 입력을 제공한다. 생성 전 `/v1/saju/preview`로 해당 서비스와 같은 계산 프로필의 실제 만세력·오행을 보여주고 동일 입력으로 한 번 생성한다. 프리뷰 실패·닫기·로그아웃·계정 변경 뒤 AI를 시작하거나 늦은 개인 결과를 표시하지 않는다.
- 운세 본문은 CR-041의 서비스/항목별 관점·도입·전개를 사용하되 기존 계산·허용 근거와 방향을 보존한다. 다양성을 위해 없는 사건·길흉·점수를 만들지 않는다. 긴 동일 문단 반복 검사 실패는 `ai_repetitive_response`이며 자동 모델 재호출을 하지 않는다.

- CR-030에 따라 화면·Swagger·카탈로그·응답 안내·AI 지침·현재 문서의 사용자 표시명은 `운세`로 통일한다. 기존 `/v1/un/...` 경로·서비스 ID·파일명과 과거 요청 원문/출처 자료는 호환성과 기록을 위해 보존한다.
- CR-031에 따라 운세 요약·본문·조언은 한자와 사주 전문용어 없이 일상어로 작성하고 검사한다. 요청 성별은 이번 문체 조정에서 말투만 선택하며 능력·역할·미래를 추가 판정하지 않는다. 정상 AI 결과에는 `interpretation.encouragement.message/alternative`와 같은 내용을 포함한 `content`를 제공한다. 계산 전용·오류 응답에는 위로를 지어내지 않고, 문체 검사 실패에 모델을 자동 재호출하지 않는다. 기존 계산 근거와 선택 가능한 사주 상세는 보존한다.
- 프론트는 `front/`의 Vite 정적 페이지다. CR-029에 따라 로컬 `localhost:5178`은 `http://localhost:9090`, `127.0.0.1:5178`은 `http://127.0.0.1:9090`에 연결한다. 운영은 `https://api.woonari.com`에 연결하고 로컬 실패 시 운영으로 전환하지 않는다. 로컬 API의 Python 설정에 두 로컬 origin CORS를 지정한다. API9090·보드18101은 변경하지 않는다.
- 마스코트는 `front/public/images/mascot.png`를 모듈 자산으로 가져와 빌드에 포함한다. 배포 결과는 `front/dist/`이며 소스·검토한 이미지·잠금파일만 Git에 게시하고 `node_modules/`·`dist/`·비밀 설정은 제외한다.
- CR-026 사용자 승인에 따라 검토한 프론트 파일을 같은 전용 저장소에 게시할 수 있다. ASP 원본·과거 사이트 자산·임의 새 프론트 파일을 자동 허용하지 않으며 게시 도구의 명시 목록을 유지한다.
- CR-027 사용자 승인에 따라 실제 정적 배포는 `./woonari front deploy|status`로 관리한다. 전용 AWS의 비공개 S3(ap-southeast-2)·CloudFront OAC·ACM(us-east-1)·기존 Route53의 `woonari.com`/`www.woonari.com`을 사용한다. CR-028은 별도 Lambda API 연결을 승인했다. 실제 리소스 기록과 원래 DNS는 `.local/woonari/deploy/`에 보존한다. 재배포는 이전 해시 자산·버전을 삭제하지 않는다.

## Lambda API (CR-028)

- CR-041 운영 로그인은 사용자 지정 네이버만 우선 준비한다. 운영 콜백 등록과 전용 외부 통신 검증의 명시적 배포 기록이 없으면 새 API·필수 로그인 프론트를 운영에 전환하지 않는다. 새 NAT/EIP·Lambda 전용 서브넷/라우팅은 기존 CR-028 범위 밖의 별도 검토안이며 승인 전에 생성하지 않는다. DB의 기존 공유 라우팅·규칙·Bedrock/DynamoDB·원장은 보존한다.
- CR-042 사용자 지정 외부 IPv4 경로는 시드니 `woonari-fck-nat` 스택의 Free 플랜 지원 `t4g.micro` 1대와 고정 ENI/EIP다. Lambda 전용 private 서브넷 두 곳에서만 NAT 경로를 사용한다. 전용 배포 기록 `api.json`의 `fck_nat`과 실제 ENI·라우트·엔드포인트 연결을 확인하고 배포하며, 경로가 다르면 배포를 중단한다. 기존 DB 공유 경로, Bedrock private DNS 및 S3·DynamoDB 게이트웨이 경로를 보존한다. 적용과 복구는 `docs/fck-nat.md`를 따른다.

- 배포·상태는 `python_api/.venv/bin/python tools/api_deploy.py deploy|status`로 관리한다. 전용 계정의 Sydney Lambda와 AWS_IAM Function URL을 별도 CloudFront OAC로 연결하고 `api.woonari.com`만 API DNS로 사용한다. 원본 URL의 익명 접근은 허용하지 않는다.
- 승인된 네트워크는 기존 private subnet 두 곳, Lambda 전용 보안그룹에서 기존 DB TCP3306, Bedrock 전용 인터페이스 엔드포인트 TCP443 및 DynamoDB 게이트웨이다. DB의 다른 기존 규칙은 유지한다.
- Lambda 환경설정은 Python 설정에서 비공개로 이관하고 `.env`는 ZIP·공개 S3·Git에 넣지 않는다. 클라우드의 미설정 소셜 로그인은 비활성화한다.
- 로컬과 Lambda는 같은 DynamoDB 원장으로 한국시간 하루 최대100회 시도를 공유한다. 기존 SQLite와 마커는 보존하며 기존 사용량보다 작게 초기화하지 않는다. DynamoDB 장애 시 별도 SQLite 한도로 대체하지 않는다.
- Function URL OAC의 POST/PUT 요청은 정확한 JSON UTF-8 본문의 SHA256 헤더가 필요하다. 프론트와 Swagger에서 동일하게 생성하며 자동 모델 재호출은 하지 않는다. 상세 절차는 `docs/lambda-deployment.md`를 따른다.

<!-- proj-kit:start -->
## 프로젝트 보드 (.project) 규칙

- 작업 전 `node .project/_tools/project-dashboard.mjs status`로 현황을 확인한다.
- 데이터 구조는 `.project/_tools/SCHEMA.md`를 따른다.
- 코드 변경은 반드시 작업(T번호)이나 수정 요청(CR번호)에 연결한다.
  - 새 요구사항 / 기획 → `proj-plan`
  - 워크플로 작업 진행 → `proj-work`
  - 수정·추가 요청 → `proj-change`
- 기능 명세(`features/*.json`의 `spec`)는 항상 현재 코드와 일치해야 한다. 코드를 바꿨으면 명세도 같이 바꾼다.
- `.project` 파일을 고친 뒤에는 `check`를 실행해 오류 0을 확인한다.
- 커밋 메시지: `[T-007][F03] 요약 (CR-002)`. 코드와 `.project` 변경은 같은 커밋.
- `.project/_tools/`는 수정하지 않는다.
- 사용자 지시(CR-017, 2026-11-23)에 따라 이 프로젝트는 `main`에서 계속 작업하고, 작업·명세 갱신과 관련 검증을 마친 변경을 전용 계정으로 `main`에 push한다. 별도 push 승인을 반복해서 요청하지 않는다.
- 기존 게시 브랜치 `publish/python-api-20261123`은 원격 main에 커밋이 보존되고 기본 브랜치 전환을 확인한 뒤 삭제한다. force push·임의 브랜치 삭제·머지는 별도 지시 없이 하지 않는다.
<!-- proj-kit:end -->
