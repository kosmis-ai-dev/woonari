# 프론트 단독 배포 · CR-066 / T-105

## 현재 절차

프론트 단독 배포 요청을 받으면 다음 세 단계만 수행합니다.

1. **Git 반영** — 검토한 변경과 보드 기록을 전용 게시 사본의 main에 함께 커밋합니다.
   저장소 루트에서 `./woonari front deploy`를 한 번 실행하면 깨끗한 main과 프론트 입력 파일의
   일치를 확인하고 전용 `./woonari git push origin main`을 실행합니다.
2. **S3 업로드** — Git 반영에 성공하면 기본 모의 모드로 빌드한 `front/dist/`만
   기존 비공개 버킷에 올립니다. 해시 자산 다음에 HTML을 올리고 이전 파일과 버전을 보존합니다.
3. **CloudFront 캐시 무효화** — 업로드가 모두 끝나면 기존 프론트 배포에 `/*` 무효화를
   한 번 요청하고 해당 요청의 상태가 `Completed`가 되는지 확인합니다.

기존 배포 기록이 없거나 대상이 맞지 않으면 중단합니다. 단독 배포에서는 인증서, DNS,
버킷 정책, OAC, 배포 구성과 API를 변경하지 않습니다. 별도의 전체 테스트나 공개 화면
점검은 실행하지 않습니다. 각 단계가 실패하면 다음 단계는 실행하지 않습니다.

## 이전 배포 기록

CR-065(2026-12-23)는 CR-064의 모바일 글자 크기와 줄바꿈을 기존 두 도메인에 반영했습니다.
공개 모의 화면에서 320px 인트로의 본문과 주요 버튼 16px, 운세 목록 하단 메뉴 13px,
390px 바이오리듬 그래프 눈금 14px를 확인했습니다. 두 도메인과 CDN의 정적 파일 10개가
빌드와 일치하며 HTTP에서 HTTPS로 이동하고 S3 직접 접근은 차단됩니다.
검증 UTC 2026-12-22T22:12:24Z.

CR-063(2026-12-17)은 CR-058~CR-062의 프론트를 기존 `woonari.com`과 `www.woonari.com`에
반영했습니다. 재미로 보는 내전생, 무료 오늘의 운세, 나를 알아보기와 바이오리듬 그래프,
상단 사주 관리와 내 사주, 오행별·사주 전체 풀이 및 보관함·아리머니 상담을 제공합니다.
공개 화면은 모의 모드입니다. CDN과 두 도메인의 정적 10파일 SHA256/MIME, HTTP에서 HTTPS로의 이동,
S3 직접 접근 차단, 공개 모바일의 운세·그래프·개인 풀이 재열람과 상담 진입을 확인했습니다.
검증 UTC 2026-12-17T09:51:09Z.

CR-057(2026-12-17)은 사주 입력에 오전·오후·모름 라디오와 시·분 숫자 입력을 적용했습니다.
모름 선택 시 시·분 칸이 접히며 저장된 시각은 수정 화면에서 복원됩니다. 공개 모바일 화면과
정적 10파일의 배포 검증을 완료했습니다. 검증 UTC 2026-12-17T07:27:24Z.

CR-056(2026-12-14)은 사주/상담 placeholder를 #b09ba5의 연한 로즈그레이로 바꿨습니다.
실제 입력값과 라벨/본문은 유지합니다. 정적10파일 전체 검증 및 실제 공개 사주에서
placeholder/입력값의 색상 분리와 취소 복귀를 확인했습니다. 검증 UTC: 2026-12-14T13:43:53Z.

CR-055(2026-12-14)는 사주 입력에서 나와의 관계를 이름/별명보다 먼저 표시합니다.
공통 폼의 순서만 바꾸고 기본값·검증·저장·디자인을 유지했습니다. 정적10파일 전체 검증과
공개 사주 폼의 순서/취소 복귀를 확인했습니다. 검증 UTC: 2026-12-14T10:54:21Z.

CR-054(2026-12-14)는 인트로를 “오늘의 운세부터, 내 사주 이야기까지.”로 바꿨습니다.
인사·설명·가입CTA·혜택/하단도 운세/사주 중심으로 맞추고 기존 색상/동작은 유지했습니다.
정적10파일 전체 검증과 공개390px 문구/마스코트/가로넘침0을 확인했습니다. 검증 UTC: 2026-12-14T10:47:08Z.

CR-053(2026-12-10)로 로그아웃 후 인트로 재시작·재가입 시 빈 필수 사주 입력과
선명한 로즈 버튼·추천 운세·지갑/분홍 배경을 재배포했습니다. 구매본문·아리머니·대화는
보존하고 일반 로그인으로 저장 사주를 선택합니다. CR-052의 년·월·일 독립 숫자 입력은 유지합니다.
CDN/양도메인 정적10파일 SHA256/MIME·HTTPS·S3직접403과 공개390px 입력/취소 재시작을
확인했습니다. 배포 검증 UTC: 2026-12-10T11:04:01Z.

공개 화면의 **모의 회원 진입·사주·운세 단품구매·보관함·아리머니 상담**은 CR-051 사용자 배포 지시로
2026-12-10 기존 `woonari.com`/`www.woonari.com`의 S3·CloudFront에 처음 반영했습니다.
로그인·충전·상담 응답은 브라우저 체험용입니다.

배포 대상은 `front/dist/`의 정적10파일입니다. 공식 `./woonari front deploy`가 상속된 앱 환경을
정리해 기본 모의모드로 빌드하고 이전 해시 파일·객체 버전은 유지합니다. 기존 전용 계정·버킷·
CloudFront·발급 인증서의 일치를 먼저 확인하고 이전 배포 기록을 비공개로 보존했습니다.
CDN과 두 도메인의 모든 파일 SHA256/MIME, HTTP→HTTPS 이동, S3 직접 접근403 및 공개
인트로/가입 선택·마스코트 로딩을 확인했습니다. 실제 API 서버/네트워크/인증 설정은 변경하지 않았습니다.

기존 `VITE_WOONARI_DATA_MODE=api`를 명시한 연결 화면은 CR-029의 호스트별 API 주소를
사용합니다. localhost/127 로컬은 같은 호스트9090, 운영은 `https://api.woonari.com`이며 로컬
실패 시 운영 재전송은 하지 않습니다. 이 계약은 기존 API모드에만 적용하고 신규 구매/상담
화면의 실제 API/PG 연결은 이후 별도 구현합니다. [프론트 실행 안내](../front/README.md)를 참고하세요.

## 구성

| 항목 | 구성 |
|---|---|
| S3 | Sydney `ap-southeast-2`의 전용 버킷, 공개 접근 차단·암호화·버전 보존 |
| CloudFront | 일반 S3 REST origin과 OAC, 서명한 HTTPS 요청으로 객체 읽기 |
| 인증서 | ACM `us-east-1`, `woonari.com`과 `www.woonari.com` 포함 |
| DNS | 기존 public hosted zone의 apex·www A/AAAA alias를 CloudFront에 연결 |
| 배포 기록 | `.local/woonari/deploy/frontend.json`, Git 제외 |

API는 별도의 Lambda·CloudFront 구성입니다. [Lambda API 배포 안내](lambda-deployment.md)를
따릅니다. 프론트는 전송할 JSON의 SHA-256 해시를 `x-amz-content-sha256`에 넣으며,
API는 정확한 woonari·www 및 전용 로컬 5178 origin만 CORS로 허용합니다.
`npm run build`는 API 호출·AI 생성 없이 정적 파일만 만듭니다.

이 배포는 CloudFormation 스택 없이 프로젝트 전용 AWS CLI로 관리합니다.
AWS 명령은 `./woonari aws ...`를 사용하며 지정 계정 확인을 통과해야 합니다.
공용 프로필·환경 키·다른 프로젝트 자격 증명으로 대체하지 않습니다.

S3 웹사이트 endpoint는 사용하지 않습니다. OAC는 일반 S3 origin에서 사용하고
CloudFront 배포에 한정한 bucket policy로 객체 읽기를 허용합니다.
[AWS OAC 안내](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)

## 업로드 대상과 순서

마스코트 원본은 `front/public/images/mascot.png`입니다. Vite가 만든
`dist/assets/mascot-*.png`와 JS·CSS를 포함해 빌드 결과만 업로드합니다.
`.env`, Python 설정, 소스 원본, `node_modules`, Git 인증·AWS 키는 업로드하지 않습니다.

해시가 붙은 자산을 먼저 올리고 최신 HTML을 마지막에 적용합니다. 기존 객체와
버전을 보존하며 `--delete`, 버킷 비우기, 오래된 자산 일괄 삭제를 하지 않습니다.
이전 HTML이 남은 브라우저도 해당 버전의 해시 자산을 계속 읽을 수 있어야 합니다.

HTML은 재검증하도록 캐시를 제한하고 해시 자산은 `immutable`로 장기 캐시합니다.
CloudFront의 최소 TTL은 `0`으로 두어 HTML의 `no-cache`·`no-store` 지시를
무시하지 않도록 합니다. [AWS 캐시 동작](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html)

## 상태 확인과 장애 대응

`./woonari front status`는 저장된 마지막 상태를 표시합니다. `invalidation_id`와
`invalidation_status`에서 요청과 완료 여부를 확인합니다. 완료 확인이 5분을 넘으면
요청 ID를 유지합니다. 이때 새 요청을 만들기 전에 기존 요청의 상태를 확인합니다.
`public_verified`는 별도 공개 검증 여부를 나타내므로 단독 배포에서는 false입니다.
직전 상태 사본은 전용 배포 디렉터리의 `frontend-before-release.json`에 보존합니다.

## 인프라 신규 구성·복구 참고 사항

새 도메인을 연결하기 전의 “주소 없음” 응답이 운영체제에 캐시된 경우, 배포 검증은
확인된 권한 DNS 서버를 직접 조회하고 해당 주소로 TLS 인증서를 검증합니다.
이때도 요청 URL과 인증서의 도메인 확인을 유지하며 시스템 DNS·hosts·프록시 설정을
바꾸거나 인증서 검증을 끄지 않습니다. 다른 사용자의 DNS 캐시는 전파 시간이 필요할 수 있습니다.

DNS를 변경하기 전 public hosted zone의 NS가 등록된 도메인의 권한 NS와 일치하는지
확인합니다. 같은 이름의 새 hosted zone을 만드는 것만으로는 연결되지 않습니다.
기존 NS·SOA·MX·TXT 등 다른 레코드는 보존합니다. CloudFront alias는 A와 IPv6용
AAAA를 사용하며 대상 상태 평가는 끕니다.
[AWS 도메인 연결 안내](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-to-cloudfront-distribution.html)

ACM의 DNS 검증 CNAME은 갱신에도 필요하므로 배포가 끝나도 유지합니다.
CloudFront용 인증서는 `us-east-1`에서 관리합니다.
[인증서 리전 요구사항](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cnames-and-https-requirements.html),
[DNS 검증과 갱신](https://docs.aws.amazon.com/acm/latest/userguide/dns-validation.html)

상태 파일은 전용 디렉터리에 비공개로 보관하고 변경 전 사본을 보존합니다.
파일을 잃었거나 손상된 경우 즉시 새 버킷·배포를 만들지 말고, 승인된 계정의
기존 도메인·리소스·태그를 확인해 연결 기록을 복구합니다. 버킷·OAC·배포·인증서·DNS를
전부 다시 만드는 작업은 재배포와 구분하며, 기존 객체·버전·설정 사본을 보존한 상태에서
각 연결을 확인해야 합니다. 다른 계정의 리소스를 이름만 보고 재사용하지 않습니다.

## 관측과 비용

운영 시 접근 로그, 필요한 CloudTrail 데이터 이벤트와 CloudFront 오류율·요청 수
지표를 확인할 수 있도록 구성을 검토합니다. 로그 보관소는 암호화하고 접근 권한과
보관 기간을 제한합니다. 로그에는 IP·요청 경로 등이 남을 수 있습니다.
이 항목은 운영 권장 사항이며 로그·이벤트·알람이 이미 활성화됐다는 의미는 아닙니다.

비용에는 S3 저장·버전 보관·요청, 적용된 CloudFront 요금제, 기존 Route53 hosted zone
등이 영향을 줍니다. 사용량 기반 CloudFront는 전송량·요청 수에 따라 달라지며,
로그·이벤트·추가 관측 기능에도 별도 비용이 발생할 수 있습니다. 새 hosted zone은
만들지 않고 기존 영역을 재사용합니다. 고정 월 비용을 가정하지 말고 실제 요금제와
사용량을 확인하세요. [S3 요금](https://aws.amazon.com/s3/pricing/),
[CloudFront 요금](https://aws.amazon.com/cloudfront/pricing/),
[Route53 요금](https://aws.amazon.com/route53/pricing/)

CR-039부터 메인은 주간·월간을 제외한15종을 나의 운세/사랑·인간관계/나를 알아보기로 묶습니다. 기존 CSS·마스코트·회원 화면을 유지하며 정적 파일만 재배포합니다. 기존 백엔드17종의 경로·계산은 유지합니다.
