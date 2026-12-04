# 운아리 · woonari front

API 미연결 메인 랜딩 (CR-024 / F13).

## 구조

```
public/
  index.html
  css/style.css
  js/          # main · brand · services
  images/      # 마스코트 · 로고
```

## 로컬 실행 (포트 5178 고정)

```bash
cd front
npm install
npm run dev
```

- Local: http://127.0.0.1:5178/
- Network: http://&lt;사설IP&gt;:5178/

`strictPort: true` — 5178이 비어 있지 않으면 시작하지 않습니다. 운아리 전용입니다.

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
