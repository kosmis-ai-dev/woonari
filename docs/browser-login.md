# 브라우저 소셜 로그인 준비와 운영 활성화

CR-032 · T-053. 프론트의 카카오·구글·네이버 버튼에서 로그인하고, 브라우저 세션으로 로그인 상태를 확인하는 흐름입니다. 운영 활성화에 필요한 나머지 설정과 외부 HTTPS 경로는 후속 작업으로 준비합니다. 운세 API와 기존 회원 데이터는 초기화하지 않습니다.

## 현재 운영 상태

CR-041의 로그인 화면과 인증 코드는 사용자 선택에 따라 로컬에서 검증했습니다. CR-042에서 운영 Lambda에 fck-nat 외부 HTTPS 경로를 연결하고 두 가용 영역에서 네이버 통신을 확인했습니다. 운영 로그인 활성화의 다음 조건은 네이버 콜백 등록 확인입니다.

CR-041 로컬 실검증에서는 사용자 네이버 로그인 후 등록된 본인 사주·만세력·오행과 메인의 본인 기본 선택·계산 전용 결과를 확인했습니다. 저장하지 않는 테스트 입력으로 연간·일일 풀이를 각각 한 번 생성하고, 생성 중 동일 입력의 만세력·오행 표시와 모바일390px의 가로 넘침 없음을 확인했습니다. 사주 정보를 추가하거나 수정하지 않았고 운영은 이전 배포를 유지합니다.

2026-12-07 CR-033 확인 기준으로 운영 Lambda는 `WOONARI_AUTH_ENABLED=false`입니다. 로컬 `python_api/.env`의 네이버 Client ID·Client secret 두 항목은 등록되어 공식 재시작 후 적용됐으며, 카카오·구글은 미설정입니다. 로컬 네이버 버튼 활성화와 로그인 시작302·호스트별 콜백·PKCE/state/nonce·상태 쿠키를 확인했습니다. CR-034에서 로컬 네이버 실제 인증·회원 로그인·새로고침 유지를 확인했습니다. 카카오·구글의 실제 제공자 인증은 아직 검증하지 않았습니다. CR-041에서 사용자가 네이버만 우선 활성화하도록 지정했습니다. 운영 검증은 완전히 설정된 제공자 한 곳 이상을 허용하고, 미설정 제공자는 비활성화하며 반쪽 키 쌍은 거부합니다. 네이버 운영 콜백은 등록 예정이며 외부 HTTPS 경로와 실제 운영 인증 검증 전에는 새 코드를 운영에 전환하지 않습니다.

전용 AWS CLI를 통한 읽기 전용 조회에서 확인한 네트워크는 다음과 같습니다. 조회 중 리소스를 변경하지 않았습니다.

| 항목 | 확인한 상태 |
|---|---|
| 계정·리전 | Woonari 전용 계정, `ap-southeast-2` |
| Lambda 서브넷 | 서로 다른 가용영역의 private 서브넷 2개 |
| private 라우팅 | 공유 라우트 테이블 1개, IPv4·IPv6 기본 경로 없음 |
| AWS 서비스 연결 | S3·DynamoDB 게이트웨이 경로 2개, Bedrock 제어·실행 인터페이스 엔드포인트 |
| Lambda 보안그룹 송신 | 모든 프로토콜에서 IPv4 `0.0.0.0/0` 허용, IPv6 전체 허용 규칙 없음 |
| 재사용 가능한 공개 서브넷 | `ap-southeast-2a`·`ap-southeast-2b`에 각각 존재, 인터넷 게이트웨이 기본 경로 확인 |

보안그룹의 송신 허용과 실제 인터넷 경로는 별개입니다. 현재 private 서브넷에는 인터넷으로 나가는 기본 경로가 없으므로 Lambda가 외부 소셜 로그인 서버의 토큰·회원정보·서명키를 조회할 수 없습니다. Bedrock용 엔드포인트는 이 외부 서버들의 통신 경로로 사용할 수 없습니다.

## 브라우저 흐름

다음은 CR-032에서 준비하는 흐름입니다. 코드·테스트 준비와 운영 활성화는 구분합니다.

| 메서드·경로 | 동작 |
|---|---|
| `GET /v1/auth/browser/providers` | 제공자 이름·설정 여부·로그인 경로 안내 |
| `GET /v1/auth/browser/session` | 허용된 프론트의 Origin을 확인하고 로그인 상태·회원·CSRF 토큰 반환 |
| `GET /v1/auth/browser/{provider}/login?frontend_origin=...` | 고정 허용 프론트를 선택하고 제공자 로그인 화면으로 이동 |
| `GET /v1/auth/{provider}/callback` | 일회성 로그인 상태를 검증하고 쿠키 발급 후 선택한 프론트로 이동 |
| `POST /v1/auth/browser/logout` | 허용 Origin·CSRF를 확인한 뒤 세션 폐기와 쿠키 삭제 |

`provider`는 `kakao`, `google`, `naver`입니다. 프론트 복귀 주소는 허용한 주소의 `/my-saju.html?login=success`, `/?login=cancelled`, `/?login=error` 중 하나이며 임의의 외부 주소로 보내지 않습니다. 잘못되거나 만료된 로그인 상태를 정상 로그인으로 처리하지 않습니다.

운영 로그인 쿠키는 `__Host-` 접두사, `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`를 사용하며 Domain을 지정하지 않습니다. 브라우저 스크립트에 access/refresh 토큰을 반환하거나 URL·localStorage에 저장하지 않습니다. 프론트는 `credentials: include`로 세션을 확인하고, 로그아웃에는 서버가 발급한 CSRF 값을 `X-Woonari-CSRF` 헤더로 함께 전송합니다.

액세스 토큰은30분, 리프레시 토큰은 최초 로그인부터48시간 동안 유효합니다. 만료된 액세스는48시간 안에서 회전 갱신하며, 최초48시간 기한은 늘리지 않습니다. 회원 사주 등록과 본인 만세력은 별도 `/my-saju.html`에서 제공합니다. 기존 Bearer 방식 회원 API의 요청 규격은 유지합니다.

## 키와 콜백 등록

키는 비공개 `python_api/.env`에 등록하고 권한600을 유지합니다. 프론트 설정이나 소스·Git·채팅·명령 인자에 넣지 않습니다. 배포 시 서버의 비공개 환경변수로 전달하며 Lambda의 전체 환경변수 4KB 한도도 확인해야 합니다.

| 제공자 | Python 설정 |
|---|---|
| 카카오 | `KAKAO_CLIENT_ID`에 REST API 키, `KAKAO_CLIENT_SECRET`에 Client secret |
| 구글 | 웹 애플리케이션의 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| 네이버 | `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` |

운영은 활성화할 제공자의 Client ID와 secret을 함께 준비합니다. 이번 배포 대상은 네이버만이며 카카오·구글은 비활성으로 유지합니다. `AUTH_PUBLIC_BASE_URL`은 `https://api.woonari.com`입니다. 각 제공자 콘솔에 등록할 운영 콜백은 다음과 같으며 새 브라우저 흐름에서도 변경하지 않습니다.

- 카카오: `https://api.woonari.com/v1/auth/kakao/callback`
- 구글: `https://api.woonari.com/v1/auth/google/callback`
- 네이버: `https://api.woonari.com/v1/auth/naver/callback`

기존 loopback 개발 콜백은 운영 주소와 별도입니다. `127.0.0.1:5178` 프론트는 `127.0.0.1:9090` API를, `localhost:5178` 프론트는 `localhost:9090` API를 사용합니다. 개발 콘솔에도 실제 콜백 호스트의 `/v1/auth/{provider}/callback`을 등록하며 두 호스트를 섞지 않습니다. CR-034부터 로컬 네이버는 로그인 시작 전에 `AUTH_PUBLIC_BASE_URL`의 고정 loopback 호스트로 맞춥니다. 처음 열린 프론트가 다른 로컬 호스트이면 상태 쿠키를 만들기 전에 같은 호스트의 API·프론트로 이동하고, 콜백과 최종 프론트도 그 호스트를 사용합니다. 다른 제공자와 일반 운세 요청의 호스트 선택은 유지합니다. 설정값 입력과 제공자 콘솔의 앱 상태·동의 항목을 준비한 뒤 실제 브라우저 로그인으로 검증해야 합니다. [기존 소셜 설정 안내](social-login.md)를 참고하세요.

## Lambda가 접속해야 하는 외부 HTTPS 서버

사용자 브라우저의 제공자 로그인 화면 접속과 Lambda 서버의 토큰 교환은 서로 다른 통신입니다. 브라우저에서 로그인 화면을 열 수 있어도 Lambda의 외부 경로가 없으면 콜백을 완료할 수 없습니다.

| 제공자 | 브라우저 로그인 | Lambda의 토큰·회원정보·서명키 조회 |
|---|---|---|
| 카카오 | `kauth.kakao.com` | `kauth.kakao.com`, `kapi.kakao.com` |
| 구글 | `accounts.google.com` | `oauth2.googleapis.com`, `openidconnect.googleapis.com`, `www.googleapis.com` |
| 네이버 | `nid.naver.com` | `nid.naver.com`, `openapi.naver.com` |

모두 TCP 443의 고정 HTTPS 엔드포인트를 사용합니다. 네이버는 [공식 OpenID Connect 메타데이터](https://nid.naver.com/.well-known/openid-configuration)의 `/oauth2/authorize`, `/oauth2/token`, `/oauth2/jwks`를 사용합니다. 과거 OAuth 문서의 `/oauth2.0/` 경로와 혼동하지 않습니다.

## 외부 송신 구성

CR-042에서 사용자가 `fck-nat`를 선택했다. 현재 적용 순서와 복구 절차는 [Woonari Lambda 외부 HTTPS 구성](fck-nat.md)을 따른다. 아래 NAT Gateway 견적과 계획 도구는 CR-041의 검토 기록이다.

현재 존재하는 `ap-southeast-2a` 공개 서브넷과 인터넷 게이트웨이를 재사용하고, 가용영역 단위의 public NAT Gateway 1개와 Elastic IP 1개를 만드는 안입니다. Lambda 전용 private 서브넷 2개와 라우트 테이블 2개를 새로 만들고 이 새 테이블에만 `0.0.0.0/0 → NAT Gateway`를 연결합니다. Lambda만 새 서브넷으로 이동하며 DB가 사용하는 기존 공유 라우트 테이블은 바꾸지 않습니다. Lambda와 DB를 공개 서브넷으로 옮기거나 DB의 인터넷 수신을 넓히지 않습니다. public NAT는 private 자원의 외부 발신을 제공하며 인터넷의 임의 신규 연결을 허용하지 않습니다. [AWS NAT 설명](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html)

이 안은 아직 적용하지 않았습니다. 실제 생성 전에는 선택한 서브넷·라우트 테이블·EIP·태그·원래 경로를 비공개 배포 기록에 보존하고, 비용과 변경 범위를 확인한 뒤 승인받습니다. 관리 명령은 `./woonari aws ... --region ap-southeast-2`만 사용하며, 전용 프로필과 실제 계정 검증을 우회하지 않습니다.

| 변경·주의점 | 영향 |
|---|---|
| public NAT 1개·EIP 1개 생성 | 유지 시간부터 비용이 발생합니다. |
| 새 Lambda 전용 private 기본 경로 | 기존 DB 경로와 서브넷은 그대로 유지합니다. Lambda는 현재 송신 보안그룹을 유지하므로 외부 HTTPS 외 IPv4 송신도 경로를 갖습니다. |
| 단일 가용영역 NAT 사용 | 해당 가용영역 장애 시 외부 로그인 통신이 영향을 받습니다. 다른 가용영역의 트래픽은 영역을 횡단할 수 있습니다. |
| 기존 경로 유지 | DB의 Lambda 보안그룹 수신, Bedrock private DNS와 S3·DynamoDB의 구체적인 경로를 보존합니다. |

송신을 HTTPS로 좁히는 경우에는 MySQL TCP 3306과 기존 AWS 엔드포인트 TCP 443도 함께 보존해야 합니다. 보안그룹의 TCP 443 허용만으로 목적지 호스트명을 제한할 수는 없습니다. 호스트별 제한은 별도 프록시·방화벽 설계가 필요하며 이 안에 자동 추가하지 않습니다.

NAT Gateway는 시간·처리량, 공개 IPv4는 시간, 통신은 해당 데이터 전송 항목으로 과금됩니다. 다른 가용영역으로 NAT를 이용하면 영역 간 전송 비용도 확인해야 합니다. [AWS 공식 VPC 요금](https://aws.amazon.com/vpc/pricing/)에서 Sydney 조건을 확인한 뒤 견적을 제시하며, 다른 리전의 예시 금액을 월 예상액으로 사용하지 않습니다.

CR-041에서 전용 프로필의 AWS Price List API로 조회한 Sydney 일반 NAT는 시간당 USD0.059, 처리량 GB당 USD0.059이며 사용 중 공개 IPv4는 시간당 USD0.005입니다. NAT1개와 IP1개를730시간 유지할 고정비는 **USD46.72**입니다. 처리량·영역 간 전송·인터넷 전송·세금·환율과 기존 리소스 비용은 포함하지 않습니다. 호출이 없어도 고정비는 발생합니다.

순수 계획 도구 `tools/api_auth_network.py`는 전용 계정·VPC·기존 Lambda 그룹, CIDR 충돌과 원래 경로를 검증하고 계획만 만듭니다. 적용 기능과 AWS 호출은 없습니다. 검토할 상세 계획은 비공개 `.local/woonari/deploy/api-auth-network-plan.json`, 원래 구성과 사전 조회는 같은 폴더의 snapshot/preflight 파일에 보존합니다. 새 서브넷 후보는 기존 주소와 겹치지 않는 private /24 두 개입니다. 실제 실행 직전 다시 조회하여 변경이 없음을 확인해야 합니다.

기존 VPC의 DNS 지원, 인터넷 게이트웨이, 기본 ACL과 Lambda ENI 실행 정책을 확인했습니다. 운영 로그인 활성화에는 네이버 운영 콜백 등록과 실제 로그인 검증이 별도로 필요합니다.

## 운영 활성화 순서

1. 네이버 키 쌍·운영 콜백·제공자 앱 상태를 준비합니다. 운영 키 준비 전에는 인증을 비활성화합니다.
2. 운영 송신 구성과 실제 검증 기록은 [fck-nat 안내](fck-nat.md)에서 확인합니다.
3. 네이버 콜백을 활성화하는 배포 전 현재 송신 경로와 DB·Bedrock·DynamoDB 연결을 확인합니다.
4. Lambda 환경변수와 실행 가드를 로그인 활성화 설정에 맞추고, 인증 스키마를 읽기 전용으로 검증한 뒤 API를 배포합니다.
5. CORS는 고정 프론트 Origin과 credentials를 허용합니다. 필요한 CSRF 헤더와 회원 API의 PUT/PATCH를 포함한 메서드 범위를 코드와 일치시킵니다.
6. 실제 브라우저에서 제공자별 성공·취소·잘못된 상태·30분 액세스 만료·48시간 갱신 기한·로그아웃을 확인합니다. 쿠키·토큰을 로그나 화면에 노출하지 않습니다.

2026-12-07 실제 API CloudFront 조회에서도 `Managed-CachingDisabled`의 최소·기본·최대 TTL이 모두 0이며, `Managed-AllViewerExceptHostHeader`가 쿠키·쿼리 전체와 Host 외 헤더를 전달하는 것을 확인했습니다. Origin과 CSRF 헤더를 전달하고 7개 HTTP 메서드를 허용합니다. Function URL은 `AWS_IAM`이며 별도 CORS 설정이 없으므로 CORS는 애플리케이션에서 관리합니다. 인증 응답은 `no-store`로 제공합니다. [AWS 관리 원본 요청 정책](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html)

CloudFront OAC의 `always` 서명은 Authorization 헤더를 AWS 서명으로 바꿉니다. 브라우저 세션은 HttpOnly 쿠키를 사용하므로 이 헤더에 서비스 토큰을 넣지 않습니다. 기존 Bearer 호출을 운영 CloudFront에서 그대로 사용할 수 있다고 가정하지 않습니다.

외부 통신 구성의 복구는 [fck-nat 복구 순서](fck-nat.md#복구-순서)를 따릅니다. 운영 인증을 이미 활성화했다면 외부 통신 차단이 로그인에 미칠 영향을 먼저 확인합니다.

## CR-033 로컬 네이버 테스트

`http://localhost:5178`에서 로그인 → 네이버를 선택할 수 있습니다. CR-034부터 네이버 로컬 콜백은 Python `AUTH_PUBLIC_BASE_URL`과 일치시킵니다. 현재 설정은 `http://127.0.0.1:9090`이므로 실제 콜백은 `http://127.0.0.1:9090/v1/auth/naver/callback`, 완료 후 프론트는 `http://127.0.0.1:5178`입니다. localhost에서 시작해도 로그인 전에 이 고정 호스트로 이동합니다. localhost 콜백을 사용하려면 해당 콜백을 콘솔에 등록하고 Python 설정도 `http://localhost:9090`으로 맞춰 재시작합니다.

이 점검은 네이버 서버의 로그인 완료나 운영 활성화를 뜻하지 않습니다. 키는 변경하거나 게시하지 않았으며 원격 환경·네트워크·기존 회원/운세 데이터·AI 사용량은 변경하지 않았습니다. 시작 경로 점검용 일회성 OAuth 요청은 기존 만료 정책을 따릅니다.

## CR-034 실제 네이버 진입 오류와 수정

2026-12-07 동일한 앱 설정으로 localhost 콜백은 네이버 서비스 오류 화면, 127.0.0.1 콜백은 해당 앱의 개인정보 동의 화면까지 진입하는 차이를 실제 브라우저에서 확인했습니다. 제공자 콘솔을 임의로 수정하지 않고, 활성 로컬 네이버의 로그인 호스트를 기존 Python 설정에 맞추도록 수정했습니다.

이동 대상은 미리 정한 두 loopback API/프론트 조합뿐이며 Origin·Host·환경 검증 이후, OAuth 상태/쿠키 생성 이전에 이동합니다. 설정이 없는 네이버는 기존503, 운영 HTTPS·카카오/구글·기존 API 방식은 유지합니다. 네이버 `/oauth2/`·PKCE·ID 토큰 검증은 변경하지 않습니다. 사용자 동의 후 CR-034에서 실제 콜백·회원 로그인·새로고침 유지를 확인했습니다.

## CR-035 브라우저 회원 API

| 메서드·경로 | 동작 |
|---|---|
| `GET /v1/auth/browser/session` | 인증 여부·회원·CSRF·refresh_available·requires_birth_registration |
| `GET /v1/auth/browser/me/overview` | 마이페이지의 세션·본인 사주 원입력·동일 입력의 만세력을 한 번에 조회 |
| `GET /v1/auth/browser/me/fortune-context` | 운세 선택 화면의 세션과 본인 사주 원입력을 한 번에 조회 |
| `POST /v1/auth/browser/refresh` | 리프레시 쿠키를 일회 회전하고 새 쿠키·세션 반환 |
| `GET /v1/auth/browser/me/birth` | 본인 사주 원입력 조회 |
| `PUT /v1/auth/browser/me/birth` | 본인 사주 최초 등록·전체 수정 |
| `PATCH /v1/auth/browser/me/birth` | 본인 사주 일부 수정 |
| `GET /v1/auth/browser/me/saju` | 저장된 본인 사주로 계산한 만세력 |
| `GET /v1/auth/browser/me/profiles` | 회원 소유 가족·지인 사주 목록 |
| `POST /v1/auth/browser/me/profiles` | 관계·별칭과 사주 추가 |
| `GET /v1/auth/browser/me/profiles/{profile_id}` | 추가한 사주 조회 |
| `PUT /v1/auth/browser/me/profiles/{profile_id}` | 추가한 사주 전체 수정 |
| `GET /v1/auth/browser/me/profiles/{profile_id}/saju` | 선택한 사주의 만세력 |

인증된 세션의 CSRF는 액세스 쿠키에 묶습니다. 사주 변경은 같은 액세스 쿠키로 회원을 식별합니다. 액세스가 만료된 익명 세션은 형식이 맞는 리프레시 쿠키가 있을 때만 갱신용 확인값을 제공하며, 이 상태를 로그인 성공으로 표시하지 않습니다. 실제 갱신은 저장소의 유효기간·폐기·회전 검증을 통과해야 합니다. 로그아웃은 검증한 확인값의 토큰에 해당하는 세션만 폐기하고 두 쿠키를 지웁니다.

자동 갱신과 저장/로그아웃은 같은 Web Lock에서 직렬화합니다. 잠금 안에서 세션을 다시 읽어 다른 탭이 먼저 갱신했다면 재사용하지 않습니다. www는 인증 초기화 전에 같은 페이지의 woonari.com으로 고정 이동해 두 별칭의 갱신 잠금을 합칩니다. Web Locks가 없는 브라우저는 자동 갱신하지 않고 다시 로그인합니다. 사주 저장은 현재 회원과 폼의 회원이 같은지 확인하며401·403·timeout에 자동 재전송하지 않습니다.

CR-038의 추가 사주는 본인 등록을 완료한 회원이 사용합니다. 모든 목록·상세·수정·계산은 쿠키 소유자에 묶고 다른 회원의 프로필은404로 처리합니다. UUID 프로필 ID 외에 회원 ID를 받지 않습니다. 본인 API는 유지하며 추가 사주를 수정해도 본인 사주를 덮어쓰지 않습니다. 저장 후 요약 보기·수정/취소·가족/지인 선택 화면은 [회원 사주 안내](member-saju.md)를 참고하세요.

CR-045의 첫 화면 조회는 액세스 쿠키에서 확인한 동일 회원의 `session`, `profile`과
`saju`를 반환하며, 만세력 계산이 실패하면 저장 정보와 `saju_error`를 제공합니다.
만료·익명 세션은 본인 사주와 계산 결과가 모두 null입니다. MySQL은 같은 읽기 전용
TLS 연결에서 세션·본인 저장값과 달력을 확인하고 응답 전 연결을 닫습니다. 가족·지인
목록은 본인 결과를 표시한 다음 별도 요청으로 불러옵니다.

CR-046의 운세 선택 화면은 `fortune-context`에서 본인 사주를 받으면 입력을 열고 가족·지인 목록을
이어 불러옵니다. 인증된 `session` 조회도 같은 읽기 저장소로 세션과 본인 사주 등록 여부를
확인합니다. 변경 및 계산 요청은 기존 쿠키·Origin·CSRF 검증과 계정 일치 확인을 사용합니다.
