# 운아리 · woonari front

운세 입력·풀이 화면을 제공하는 프론트 (CR-028 / T-049, 명칭 한글화 CR-030 / T-051).

## 운세 요청

17개 서비스 버튼에서 생년월일·태어난 시각·성별·양력/음력·윤달과 조회 날짜를
입력합니다. 연간 운세는 조회 연도를, 서로를 성장시키는 비결은 상대방 정보도 받습니다.
탄생석은 양력 생일만 사용합니다. 성별과 출생 시각을 임의로 추정하지 않습니다.

`운세 풀이 보기`는 실제 본문 생성, `계산만 확인`은 본문 없이 계산 결과를 요청합니다.
CR-029부터 현재 화면의 호스트명으로 API 주소를 선택합니다.

| 프론트 주소 | 호출할 API |
|---|---|
| `http://localhost:5178` | `http://localhost:9090` |
| `http://127.0.0.1:5178` | `http://127.0.0.1:9090` |
| `https://woonari.com`, `https://www.woonari.com` 등 다른 호스트 | `https://api.woonari.com` |

로컬 API가 꺼져 있거나 요청에 실패하면 연결 오류를 표시하며 운영 API로 재전송하지 않습니다.
브라우저 자바스크립트에 API 키·로그인 토큰을 전달하지 않습니다. 요청 본문의 SHA-256 헤더는 Lambda 원본 서명을 위한 공개 무결성
값입니다. 같은 UTF-8 JSON 문자열을 해시하고 전송하며 자동 재시도하지 않습니다.

공개 API의 배포·CORS·공유 호출 한도는 [Lambda 배포 안내](../docs/lambda-deployment.md)를
따릅니다. 요청 제한시간은150초이며 서버와 로컬이 합산한 하루 AI 한도를 표시합니다.

입력은 메모리의 현재 폼에서만 사용하고 브라우저 저장소에 기록하지 않습니다.
화면을 닫으면 입력과 결과를 비웁니다. 결과 본문·제목·계산값은 HTML로 실행하지 않고
텍스트로 표시합니다. 오류와 하루 호출 한도 안내는 입력 화면에서 확인할 수 있습니다.

CR-031부터 AI 응답의 `interpretation.encouragement`에 위로 문장 `message`와 대안
`alternative`가 있으면 계산 상세 앞의 **마음에 전하는 한마디** 카드에서 보여줍니다.
브라우저는 서버가 보낸 문장을 그대로 안전한 텍스트로 표시하며 성별이나 말투를 추정하지
않습니다. 해당 항목이 없는 이전 응답은 기존 풀이를 표시하고, 계산만 확인한 결과에는
위로나 대안을 임의로 만들지 않습니다.

## 로그인 준비

CR-032의 로그인 버튼은 카카오·구글·네이버를 선택하고 브라우저 세션 상태와 로그아웃을
제공합니다. 키가 없거나 운영 인증이 비활성인 제공자는 준비 중으로 표시합니다.
로그인 성공은 API의 세션 조회로 확인하며 URL의 성공 표시만으로 판단하지 않습니다.
토큰은 API의 HttpOnly 쿠키에만 보관하고 자바스크립트·저장소에는 넣지 않습니다.
브라우저 세션은 최대15분이며 만료 후 다시 로그인합니다. 운세는 로그인 없이 이용할 수 있습니다.
실제 인증 설정과 운영 외부 통신 조건은 [브라우저 로그인 안내](../docs/browser-login.md)를 참고하세요.

## 구조

```
public/
  index.html
  css/style.css
  js/          # main · brand · services · fortune-* · auth-api · auth-ui
  images/      # 마스코트 · 로고
```

## 로컬 실행 (포트 5178 고정)

```bash
cd front
npm install
npm run dev
```

- Local: http://127.0.0.1:5178/
- Local: http://localhost:5178/

로컬 API도 저장소 루트의 `./woonari start`로 실행합니다. 포트는9090이며 API의
`WOONARI_CORS_ORIGINS`에는 두 로컬 프론트 origin을 허용해야 합니다.

`strictPort: true` — 5178이 비어 있지 않으면 시작하지 않습니다. 운아리 전용입니다.

클라이언트 요청·입력·표시 검증은 저장소 루트에서
`node --test tools/test_frontend_client.mjs`로 실행합니다. 실제 API·AI는 호출하지 않습니다.

## 배포용 빌드

```bash
npm run build
```

배포할 파일은 `front/dist/`에 생성됩니다. 마스코트 원본은
`public/images/mascot.png`이며 `public/js/main.js`에서 자산으로 가져와
`dist/assets/mascot-*.png`에 자동 포함됩니다. 개발용 파일 경로를 그대로
사용하지 않고 빌드가 생성한 이미지 주소를 사용합니다.

## 로고

- 140×140: `public/images/logo-140.png` / `.jpg`
- 워드마크: `public/js/brand.js` (운아리 + woonari)
