# Lambda API 배포 · CR-028 / T-048·T-049

Python API는 `https://api.woonari.com`에서 제공하고 `https://woonari.com`과
`https://www.woonari.com`의15종 운세 화면에서 호출합니다. 주간·월간을 포함한 기존17종 API 경로는 호환성을 위해 유지합니다. 정적 파일 배포는
[프론트 배포](frontend-deployment.md), 입력·결과 화면은 [프론트 안내](../front/README.md)를
따릅니다. 실제 배포 완료는 상태 명령과 HTTPS 응답으로 확인합니다.

CR-029에 따라 로컬 화면은 로컬 API를 사용합니다. `localhost:5178`은
`http://localhost:9090`, `127.0.0.1:5178`은 `http://127.0.0.1:9090`을 호출합니다.
로컬 요청 실패 시 Lambda로 우회하지 않습니다. 이 문서의 공개 Lambda 주소는 운영 화면과
명시적인 배포 검증에 사용합니다.

## 구성

| 항목 | 설정 |
|---|---|
| 공개 입구 | `api.woonari.com` → CloudFront → Lambda Function URL |
| 원본 접근 | Function URL은 `AWS_IAM`, CloudFront OAC가 SigV4 서명 |
| Lambda | Sydney `ap-southeast-2`, Python 3.13, x86_64, 메모리1024 MiB |
| 요청 시간 | AI90초, Lambda110초, CloudFront origin120초, 화면150초 |
| 임시 영역 | `/tmp`512 MiB. 영속 데이터·호출 한도 저장에는 사용하지 않음 |
| 동시 실행 | Lambda reserved concurrency는 설정하지 않음 |
| DB | 기존 전용 RDS MySQL `woonari`, TLS 인증서·호스트명 검증 |
| AI | 승인된 별도 AI 계정의 Bedrock 장기 키 |
| 호출 한도 | DynamoDB `woonari-ai-quota`, 한국시간 하루 최대100회 공유 |
| 로그 | `/aws/lambda/woonari-api`, 보관14일 |
| 배포 기록 | `.local/woonari/deploy/api.json`, 비공개·Git 제외 |

CloudFront는 API 응답을 캐시하지 않습니다. Lambda 리소스 정책은 해당 CloudFront
배포에서만 `InvokeFunctionUrl`과 Function URL을 통한 `InvokeFunction`을 허용합니다.
브라우저에 AWS 키나 `X-API-Key`를 전달하지 않습니다.

CR-041의 최종 적용은 사용자 지정에 따라 로컬만 진행합니다. 운영 API·프론트·설정·AWS 리소스를 변경하지 않습니다.

운영은 CR-041 전환 전의 이전 배포로 운세 기능과 로그인 준비 상태를 제공합니다. `WOONARI_AUTH_ENABLED=false`로 설정하여
로그인 실행·회원 정보·회원 사주 API를 등록하지 않습니다. 브라우저용 제공자 목록과 익명 세션
조회만 공개해 로그인 화면에 준비 상태를 표시합니다. [브라우저 로그인 준비](browser-login.md)를 참고하세요.
제공자 키 설정·실제 로그인 검증 전에는 로그인 가능한 상태로 안내하지 않습니다.
CR-041 코드는 모든 계산에 로그인 세션을 요구합니다. 네이버 운영 콜백 등록·외부 통신 검증 전에는 새 코드를 배포하지 않습니다. 배포기는 준비 기록이 없으면 업로드·인프라 변경 전에 중단하며 인증을 비활성화한 우회를 허용하지 않습니다.

## 페이지 진입 시 Lambda 시작

현재 운영 프론트는 홈과 내 사주 화면을 먼저 렌더링하고 `GET /v1/auth/browser/session`을
비동기로 보냅니다. CR-045를 적용한 로컬 프론트에서는 내 사주 페이지가
`GET /v1/auth/browser/me/overview`로 세션·본인 사주·만세력을 함께 가져옵니다.
진입 요청이 진행 중에는 초기 페이지 표시·포커스 이벤트도 같은 결과를 기다립니다.
운영 API CloudFront는 캐시를 비활성화하므로 해당 요청이 Lambda에 도달해 앱을 초기화합니다.

방문 직후 `/health`를 별도로 보내면 진입 조회와 동시에 두 Lambda 실행 환경이 시작될
수 있습니다. 진입 요청 한 건을 활용하고 이후 요청이 동일한 환경을 재사용할 수 있는
시간을 확보합니다. 초기화가 끝나기 전에 다음 요청을 보내거나 동시 요청으로 Lambda가
확장될 때는 첫 요청 지연이 발생할 수 있습니다. 로컬에서는 진입 요청을 로컬 API로
보냅니다.

## 본문 해시와 CORS

POST/PUT은 실제 전송하는 JSON 문자열의 UTF-8 바이트를 SHA-256으로 계산하고,
소문자16진수 값을 `x-amz-content-sha256`에 담습니다. 비밀 인증 키가 아니라 CloudFront가
본문을 포함한 원본 요청에 서명하는 데 사용하는 공개 해시입니다. 해시 계산 후 JSON의
공백·키 순서·내용을 변경하면 안 됩니다. 프론트 클라이언트와 공개 Swagger는 실제
전송할 본문에서 해시를 계산합니다.

CORS는 다음 origin만 허용합니다.

- `https://woonari.com`
- `https://www.woonari.com`
- `http://127.0.0.1:5178`
- `http://localhost:5178`

와일드카드 origin은 허용하지 않습니다. 정확한 위 origin에만 credentials CORS를 허용하며,
브라우저 로그인 세션 요청은 `credentials: "include"`를 사용합니다. 세션 쿠키는 HttpOnly이며
변경 요청에는 정확한 Origin과 CSRF 검증을 함께 적용합니다. 운세 계산 요청도
`credentials: "include"`로 JSON·본문 해시·CSRF를 전송합니다. 생년월일·로그인 토큰은
localStorage·sessionStorage에 저장하지 않습니다. CORS는 API 인증 수단이 아닙니다.

## DB·AI 네트워크

사주·운세 계산은 한 계산에 들어가는 만세력 조회들에 MySQL TLS 연결을 재사용합니다.
연결을 처음 열 때 만세력 출처를 확인하며, 계산을 마치거나 조회가 실패하면 연결을
닫습니다. 동시 요청은 각각 연결을 열고, AI가 본문을 작성하는 동안에는 이 연결을
점유하지 않습니다.

CR-042의 운영 외부 HTTPS 경로는 [fck-nat 구성](fck-nat.md)을 따른다. `api.json`에 `fck_nat`이 있으면 배포 도구는 기록된 두 Lambda 서브넷과 해당 라우트·ENI, S3·DynamoDB·Bedrock 엔드포인트를 확인한다. 아래 기본 경로가 없는 서브넷 선택은 CR-042 설정이 없는 환경의 절차다.

배포 도구는 Python 설정의 DB 호스트와 일치하는 기존 RDS의 VPC를 확인하고, 서로 다른
가용영역의 기존 private subnet2개를 Lambda에 지정합니다. 새 VPC·NAT Gateway·인터넷행
default route를 만들거나 DB 공개 설정을 변경하지 않습니다.

DB의 기존 보안그룹에는 Lambda 전용 보안그룹에서 MySQL 포트로 들어오는 규칙만
추가합니다. Bedrock·Bedrock Runtime은 private DNS를 켠 interface endpoint,
DynamoDB는 해당 private route table의 gateway endpoint를 사용합니다. Interface
endpoint의 수신은 Lambda 전용 보안그룹의 TCP443으로 제한합니다. Interface endpoint는
도구가 선택한1개 subnet에 배치하므로 운영 시 해당 가용성과 시간당 요금을 확인합니다.

Lambda 실행 역할은 전용 호출 한도 표의 `GetItem`·`UpdateItem`, 자기 로그에 쓰기 권한을
가집니다. VPC 연결에 필요한 ENI 관리는 Lambda 서비스에 허용하고 함수 코드에서 같은
작업을 실행하는 요청은 `lambda:SourceFunctionArn` 조건으로 거부합니다.
DB·CLI 계정과 기존 Bedrock AI 계정은 분리합니다.

## 공유 AI 호출 한도

클라우드와 로컬은 같은 `AI_QUOTA_TABLE`·`AI_QUOTA_REGION`·`AI_QUOTA_LEDGER_ID`를
사용합니다. 로컬은 전용 AWS CLI bridge, Lambda는 확인된 실행 역할의 임시 인증으로
DynamoDB에 접근합니다. 공용 AWS profile이나 데스크톱의 다른 계정으로 대체하지 않습니다.

기존 SQLite 사용 횟수는 공유 기록의 최소값으로 옮기며 이미 큰 공유 값을 낮추지
않습니다. 기존 파일과 이전 기록을 보존하고 표·ledger ID를 새로 만들어100회를 늘리지
않습니다. 모델 전송 직전에 조건부 갱신으로1회를 예약하며 전송 후 실패도 차감합니다.
자동 재시도·환불은 하지 않습니다. 기록을 확인할 수 없으면 `503 ai_quota_unavailable`로
AI 호출을 중단하고 SQLite나 Lambda의 `/tmp`로 전환하지 않습니다.

`GET /v1/ai-usage`에서 `used`·`remaining`·한국시간 초기화 시각을 확인합니다.
`429 ai_daily_limit_reached`이면 한국시간 다음 날 자정 이후 다시 요청합니다.
`include_ai=false` 계산과 입력 오류는 AI 호출 횟수를 차감하지 않습니다.

## 배포와 확인

최초 준비 시 운영 의존성을 Linux Python3.13 전용 staging에 설치합니다. 로컬 가상환경의
macOS 바이너리를 Lambda에 복사하지 않습니다. staging은 운영 의존성만 담는 전용 폴더입니다.

```sh
python_api/.venv/bin/python -m pip install --no-compile \
  --target .local/woonari/build/lambda \
  --platform manylinux_2_28_x86_64 --platform manylinux2014_x86_64 \
  --python-version 3.13 --implementation cp --abi cp313 --only-binary=:all: \
  -r python_api/requirements-lambda.lock
python_api/.venv/bin/python tools/api_package.py
```

패키지 도구는 공개 RDS CA만 `certs/rds-ca.pem`으로 포함하고, 비밀 설정·링크·다른 플랫폼의
바이너리·250MiB 초과 파일을 거부합니다. 원본 SQLite 호출 원장과 전용 배포 상태는 별도
보존해야 하며, 기존 한도를 새 원장으로 초기화하는 배포는 허용하지 않습니다.

관리 작업은 내부에서 전용 `./woonari aws ...`를 사용합니다. 저장소 루트에서 전용 Python
환경으로 실행합니다.

```sh
python_api/.venv/bin/python tools/api_deploy.py deploy
python_api/.venv/bin/python tools/api_deploy.py status
python_api/.venv/bin/python tools/api_verify.py
```

`api_verify.py`의 기본 검사는 AI를 호출하지 않습니다. 네이버만 준비된 제공자 목록·활성 인증
경로·익명 계산19개401/no-store·CORS·원본 URL403과 공유 한도 변화0을 검사합니다.
CR-041부터 `--ai`는 네트워크 접근 전에 종료하고 로그인한 화면에서 검증하도록 안내합니다.
개인 토큰이나 쿠키를 CLI 인자·파일에 넣지 않습니다.

실제 계정·전용 profile·기존 RDS·도메인의 권한 NS가 일치해야 합니다. ACM 인증서는
`us-east-1`, API 실행은 `ap-southeast-2`에서 관리합니다. 기존 apex·www·NS·MX·TXT를
보존하고 API의 A/AAAA alias와 필요한 인증서 검증 CNAME을 관리합니다.

API 비밀값은 Python Settings에서 배포용 비공개 Lambda 환경변수로 전달합니다.
`python_api/.env`, AWS·Git 관리 인증, 배포용 설정 JSON·ZIP·로그를 Git이나 프론트 S3에
넣지 않습니다. Lambda 환경변수가 포함된 AWS 응답을 채팅에 출력하지 않고 배포 도구의
값을 제외한 상태 표시를 사용합니다.

확인은 HTTPS 인증서·DNS, `/health`, `/openapi.json`, CORS preflight, 익명 계산 차단,
실제 네이버 로그인, 회원의 프리뷰·계산·화면 AI 결과 순서로 진행합니다. AI 실검증은 공유 잔여
횟수를 확인하여 필요한 만큼만 수행하고 타임아웃에 자동 재전송하지 않습니다.
`/health` 성공만으로 AI 본문 생성 성공을 판단하지 않습니다. 프론트 재배포는 별도
`./woonari front deploy`를 사용하고 기존 해시 자산을 삭제하지 않습니다.

CloudFront·인증서·endpoint가 준비 중이면 기존 리소스와 비공개 상태 기록을 재사용하여
완료를 확인합니다. 실패를 해결하기 위해 DB를 공개하거나 Function URL 인증을 풀거나
다른 계정으로 바꾸지 않습니다. VPC endpoint·CloudFront·Lambda·DynamoDB·로그에는
사용량·보관 등에 따른 요금이 발생하므로 전용 계정의 사용 현황을 확인합니다.
