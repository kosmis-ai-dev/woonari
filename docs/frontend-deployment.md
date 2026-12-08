# 프론트 정적 배포 · CR-027·CR-028 / T-047·T-049

`front/`의 화면을 S3와 CloudFront로 배포하는 운영 절차입니다. 배포 대상은
`front/dist/`의 정적 파일입니다. CR-028부터 운세 입력·결과 화면이
`https://api.woonari.com`을 호출합니다. DB·Bedrock 연결은 API 서버가 담당하고 프론트에는
접속 키를 넣지 않습니다. 소셜 로그인은 이번 공개 배포에서 제공하지 않습니다.
실제 리소스 상태와 배포 완료 여부는 전용 명령으로 확인합니다.

로컬 실행은 CR-029의 호스트별 주소 선택을 적용합니다. `localhost:5178`은
`http://localhost:9090`, `127.0.0.1:5178`은 `http://127.0.0.1:9090`을 호출하며,
운영 woonari 화면은 `https://api.woonari.com`을 호출합니다. 로컬 API 연결 실패를
운영 API 재전송으로 처리하지 않습니다. [프론트 실행 안내](../front/README.md)를 참고하세요.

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

## 빌드와 재배포

프로젝트 루트에서 다음 순서로 실행합니다.

```sh
cd front
npm ci
npm run build
cd ..
./woonari front deploy
./woonari front status
```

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

`./woonari front status`로 저장된 연결 정보를 기준으로 상태를 확인합니다.
배포 완료 판단에는 ACM 발급, CloudFront 적용 완료, DNS 반영과 실제 HTTPS 응답을
함께 확인합니다. 루트 HTML뿐 아니라 JS·CSS·마스코트 이미지도 정상 응답해야 합니다.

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
