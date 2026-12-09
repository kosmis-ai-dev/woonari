# Woonari Lambda 외부 HTTPS 구성

CR-042 · T-071. 시드니의 Woonari 전용 VPC에서 운영 Lambda의 두 private 서브넷이 `fck-nat`를 통해 네이버와 외부 HTTPS 서비스에 연결한다. Lambda 전용 라우트 테이블을 사용하며 기존 MySQL 통신은 VPC 로컬 경로로, Bedrock은 기존 private DNS로, S3와 DynamoDB는 게이트웨이 엔드포인트로 연결한다.

`infra/woonari-fck-nat.json`은 `t4g.micro` 한 대, 암호화 gp3 8GB, Elastic IP와 고정 primary ENI를 선언한다. Woonari의 AWS Free 플랜이 `t4g.nano` 실행을 거부했고 `t4g.micro`와 공식 AMI의 자격을 확인했다. Auto Scaling Group의 최소·최대·희망 용량은 각각 1이다. 같은 가용 영역 안에서 인스턴스를 교체할 때 고정 인터페이스를 재사용한다. 교체 중 외부 연결이 잠시 끊길 수 있고 해당 가용 영역 전체 장애는 이 구성에서 복구되지 않는다. 운영자는 SSM으로 OS 업데이트와 상태를 관리한다. SSH 인바운드 없이 전용 서브넷에서 들어오는 TCP 443 전달과 관리용 HTTPS 송신을 허용한다.

앞서 조회한 시드니 단가의 월 730시간 기준 추가 고정비는 크레딧 적용 전 **약 USD12.16**이다. 전송료·세금·기존 엔드포인트 비용은 별도다. `standard` CPU 크레딧을 사용하므로 지속 부하에서 처리량이 줄 수 있다. 실제 부하와 연결 상태를 보고 인스턴스 크기를 평가한다.

2026-12-09 두 가용 영역에서 네이버 OIDC 설정과 JWKS의 HTTPS 200, 자격 증명 없는 사용자 정보 조회의 401, Bedrock 제어·실행 엔드포인트의 사설 IPv4 TLS를 확인했다. 전환 후 운영 API의 MySQL 상태·합성 입력 계산·DynamoDB 사용량 조회·OpenAPI가 모두 정상 응답했다. 전환 전후 코드 해시, 실행 역할, 기존 공유 라우트, DB 보안그룹과 엔드포인트 정책을 대조했다. 배포 상태와 원래 연결 기록은 `.local/woonari/deploy/`에 보관한다.

## 적용 및 검증

1. `./woonari aws`로 전용 계정·리전, 기존 Lambda 설정의 RevisionId·서브넷·보안그룹, 기존 라우트·엔드포인트 연결·공식 AMI의 소유자와 아키텍처를 확인한다. 비공개 배포 폴더에 원래 상태를 기록한다.
2. CloudFormation 스택 `woonari-fck-nat`의 변경 세트에서 전용 리소스만 생성하는지 확인한다. 스택 출력의 두 private 서브넷·라우트, ENI·EIP·Auto Scaling Group을 확인한다. 실제 EC2 상태 검사도 통과해야 한다.
3. 기존 S3·DynamoDB 게이트웨이 엔드포인트에 새 라우트 테이블 두 개를 추가한다. `tools/api_deploy.py`의 `validate_fck_nat_network(state)`가 이 경로와 Bedrock 구성을 검증한다.
4. `tools/fck_nat_probe.py`를 각 private 서브넷에 연결한 임시 Lambda에서 호출해 네이버 공개 HTTPS와 Bedrock 사설 IPv4 TLS를 점검한다. 네이버 사용자 정보 경로에서 자격 증명 없는 요청의 401은 통신 성공이다. 점검 함수와 전용 실행 역할은 검증 이후 정리한다.
5. 운영 Lambda의 VPC 설정만 갱신하고 상태, 공개 API의 합성 입력 계산, 일일 사용량 조회를 검증한다. 검증 완료 후 `api.json`의 `fck_nat` 기록을 저장한다. 재배포 도구는 이 기록과 실제 리소스의 연결이 일치하는지 확인한다.

외부 경로 검증과 소셜 로그인 검증은 별개다. 실제 운영 네이버 로그인은 개발자센터의 `https://api.woonari.com/v1/auth/naver/callback` 등록과 로그인 콜백 검증이 필요하다. [브라우저 로그인 안내](browser-login.md)

## 복구 순서

1. `.local/woonari/deploy/api-fck-nat-rollback-vpc.json`의 원래 VPC 연결과 현재 Lambda RevisionId를 확인한다. 운영 Lambda에서 원래 서브넷과 보안그룹을 적용한 뒤 상태·계산·사용량 조회를 확인한다.
2. 임시 점검 스택이 있으면 먼저 삭제하고 Lambda 네트워크 인터페이스가 해제될 때까지 기다린다. 기존 S3·DynamoDB 엔드포인트에서 이번 작업이 추가한 라우트 테이블 두 개만 제거한다.
3. `woonari-fck-nat` 스택을 삭제하면 전용 경로·서브넷·Auto Scaling Group·고정 ENI·EIP가 정리된다. 스택 삭제 완료와 EIP 해제를 확인한다.
4. 비공개 배포 기록의 활성 `fck_nat`·서브넷·테이블을 실제 복귀 상태에 맞춘다. 기존 증거와 원래 구성 기록은 보관한다.
