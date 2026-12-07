# 운세 FastAPI

생년월일시와 조회 날짜로 사주·운세를 계산하고, AI가 계산 결과에 맞는 한국어 본문을 작성합니다. API 응답에는 운세 본문과 결과 데이터만 제공합니다.

공개 API 주소는 `https://api.woonari.com`, 프론트는 `https://woonari.com`입니다.
현재 Lambda는 운세 기능을 공개하고 소셜·회원 경로는 비활성화합니다. 로컬과 Lambda의
AI 한도는 같은 DynamoDB 기록으로 한국시간 하루 최대100회를 공유합니다.
[Lambda 배포·본문 해시·CORS 안내](../docs/lambda-deployment.md)를 참고하세요.

## 실행

Python 3.11 이상을 사용합니다. 준비된 작업 환경에서는 저장소 루트에서 실행합니다.

```sh
./woonari start
./woonari status
./woonari stop
```

새 환경에서는 의존성과 프로젝트 전용 설정을 준비합니다.

```sh
python3 -m venv python_api/.venv
python_api/.venv/bin/python -m pip install -r python_api/requirements.lock
./woonari init
./woonari auth init
```

새 환경은 `python_api/.env`에 필요한 소셜 로그인·AI·DB 값을 입력한 뒤 `./woonari start`로 실행합니다. 기존 `.local` API 설정을 사용하는 환경은 `auth init`보다 먼저 `./woonari config migrate-api`를 실행하여 기존 설정을 함께 이전합니다. [로컬·배포 환경설정](../docs/python-runtime-config.md)을 참고하세요.

- Swagger: <http://127.0.0.1:9090/docs>
- 프로젝트 보드: <http://127.0.0.1:18101/>
- 운세 목록과 입력 안내: `GET /v1/un-services`
- 기본 운세 목록: `GET /v1/fortunes`
- 운세 실행: `POST /v1/un/{id}` 또는 `POST /v1/fortunes/{kind}`
- 사주팔자·음양력 계산: `POST /v1/saju`
- AI 일일 사용량: `GET /v1/ai-usage`
- 서버 상태: `GET /health`

목록과 Swagger에는 현재 결과를 제공할 수 있는 항목만 표시합니다. 미지원 항목은 `503 result_unavailable`로 응답합니다.

## Swagger에서 운세 결과 보기

상단 **서비스 운세 · AI 본문 제공** 그룹에는 선별한 운세의 대표 경로를 모았습니다. [17종과 입력 조건](../docs/service-offerings.md)을 확인하세요. 현재 필요한 자료가 준비된 항목만 표시하므로 실행 환경에 따라 목록이 줄어들 수 있습니다.

1. 원하는 운세를 펼치고 **Try it out**을 누릅니다.
2. 첫 번째 **실제 AI 운세 내용 받기** 예시를 선택합니다. `include_ai: true`입니다.
3. `birth`와 `target_date`를 수정하고 **Execute**를 누릅니다. 두 사람의 정보가 필요한 항목에는 `partner`도 입력합니다.
4. 응답의 `content`에서 운세 본문을 읽습니다.

두 번째 **계산만 확인** 예시는 `include_ai: false`입니다. AI를 호출하지 않고 `result`만 제공합니다. 공통 `/v1/fortunes/{kind}` 경로에서는 Examples를 바꿔도 `kind`가 자동 변경되지 않으므로 코드도 직접 선택합니다.

## 응답

AI 본문을 요청하면 다음 값을 제공합니다.

| 필드 | 내용 |
|---|---|
| `content` | 요약·항목별 해석·조언·격려·대안을 연결한 운세 본문 |
| `interpretation.summary` | 해석 요약 |
| `interpretation.sections` | `topic`, `text`로 나눈 항목별 해석 |
| `interpretation.practical_advice` | 실천 조언 |
| `interpretation.encouragement.message` | 따뜻한 격려 |
| `interpretation.encouragement.alternative` | 부담을 낮춘 작은 대안 |
| `result` | 운세 종류·조회 기간·사주·점수·항목별 계산 결과 |

`include_ai: false` 요청에는 본문 없이 `result`만 제공합니다. `/v1/saju`는 `solar_birth`, `lunar_birth`, `pillars`, `day_master`, `elements`, `solar_term_window`를 반환합니다.

AI 본문은 한자·명리 전문용어 없이 쉬운 한국어로 설명합니다. 입력 성별은 문체 선택에 사용하며, 계산 결과나 성별에 따른 능력·역할·미래를 새로 판단하지 않습니다. AI 본문이 있으면 서버 규칙으로 격려와 대안을 항상 더하며 별도 AI 호출은 하지 않습니다. [말투·격려·검사 기준](../docs/reading-style.md)을 참고하세요.

응답에는 출처 파일·개발 상태·이식 정보·조회 조건·내부 검증 계약을 포함하지 않습니다. 계산 및 본문 검증은 서버 내부에서 수행합니다.

## 입력 예시

```json
{
  "birth": {
    "year": 1990, "month": 5, "day": 17,
    "hour": 14, "minute": 30,
    "calendar": "solar", "leap_month": false,
    "gender": "male"
  },
  "target_date": "2027-01-01",
  "include_ai": true
}
```

`birth`의 년월일·시간·성별은 필수이며 분은 기본 0입니다. 한국시간을 사용하며 `calendar`는 `solar`=양력, `lunar`=음력, `gender`는 `male`=남성, `female`=여성입니다. 음력 윤달만 `leap_month: true`로 지정합니다. 시간을 모른다고 임의 시각으로 보정하지 않습니다.

입력 및 변환된 양력 날짜의 지원 범위는 **1900-01-01~2050-12-31**이며 `target_date`는 출생일 이후여야 합니다. 존재하지 않는 날짜·윤달은 거절합니다. 양력 날짜를 확정할 수 없는 음력 요청은 `422 ambiguous_lunar_date`입니다. 1900-01-01~01-05는 월간 기간을 계산할 수 없어 `422 calendar_boundary_unavailable`로 응답합니다.

사주 계산만 필요하면 다음과 같이 요청합니다.

```json
{
  "birth": {
    "year": 1990, "month": 5, "day": 17,
    "hour": 23, "minute": 30, "gender": "male"
  },
  "calculation_profile": "dotong"
}
```

`calculation_profile`의 기본값은 `dotong`이며 `today_inline`도 선택할 수 있습니다. 두 기준은 23:30 이후 시주의 일간 적용 방식이 다릅니다. 운세 API는 항목별 기준을 자동 적용합니다. 역사적 표준시·DST·출생지별 진태양시 보정과 해외 출생은 지원하지 않습니다.

## 연간 운세

`POST /v1/fortunes/yearly`는 **2027년 포함 1900~2050년**의 연간 본문을 생성합니다. 개인 사주와 대상 연도의 간지·십성 관계를 바탕으로 양력 연도 전체를 해석합니다. 별점·점수·부적은 제공하지 않습니다.

## AI 설정과 호출 한도

소셜 로그인·AI·DB 설정은 `python_api/.env`를 Python의 `app.config.Settings`에서 직접 읽습니다. 공식 실행기는 다른 프로젝트의 키나 터미널에 상속된 앱 설정을 가져오지 않습니다. 현재 연결 대상은 Amazon Bedrock의 Claude입니다. 기존 설정을 이전할 때는 `./woonari config migrate-api`를 먼저 실행합니다.

```dotenv
AI_PROVIDER=bedrock
BEDROCK_MODEL_ID=
BEDROCK_REGION=
BEDROCK_AUTH_MODE=api_key
BEDROCK_ACCOUNT_ID=
AWS_BEARER_TOKEN_BEDROCK=
AI_DAILY_CALL_LIMIT=100
AI_TIMEOUT_SECONDS=45
AI_MAX_CONCURRENCY=4
```

모델·리전·장기 키·승인된 AI 계정은 같은 `.env`에서 설정합니다. DB 계정과 AI 계정은 분리하며 다른 인증·계정으로 자동 전환하지 않습니다. 배포용 Python 직접 실행은 `api_key` 방식을 사용합니다. `iam`은 Python 설정 파일이 없는 기존 공식 로컬 실행기의 호환 경로에만 남겨 둡니다. 설정 파일 권한·직접 실행 시 환경변수 우선순위·운영 필수값은 [Python 환경설정 안내](../docs/python-runtime-config.md)를 따릅니다.

설정 후 `./woonari stop` / `./woonari start`로 재시작합니다. `/health`의 설정 상태는 실제 모델 호출 성공과 다르며 POST 결과로 생성 여부를 확인합니다. AI 연결이 준비되지 않은 경우는 `503 ai_not_configured`, 모델 응답을 처리하지 못하면 `502`, 응답 대기 시간 초과는 `504`입니다.

AI 본문에 한자·명리 전문용어가 있으면 `502 ai_jargon_detected`로 응답합니다. 같은 요청에서 AI를 다시 호출하거나 계산 근거를 바꾸어 통과시키지 않습니다. 모델 전송 후 발생한 이 오류도 일일 사용량에 포함됩니다.

AI 모델 전송 시도는 **한국시간 하루 최대 100회**입니다. 모든 경로가 같은 영속 사용량 기록을 공유하며 재시작·동시 요청·조회 날짜 변경으로 초기화되지 않습니다. 로컬 설정 이전 후에도 기존 `.local/woonari/ai/usage.sqlite3`와 잠금 기록을 보존합니다. 전송 후 오류도 차감합니다. `GET /v1/ai-usage`에서 사용·잔여·다음 초기화 시각을 확인할 수 있습니다. 한도 초과는 `429`이며 계산 요청·입력 오류·전송 전 차단은 차감하지 않습니다. 사용량 DB를 삭제하지 마세요.

OpenAI도 전용 `AI_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`로 선택할 수 있습니다. 키는 채팅·명령 인자·소스에 기록하지 않습니다.

## 개발과 검증

공개 응답 스키마와 변환은 `app/public_models.py`, `app/public_results.py`, `app/public_catalog.py`, `app/public_errors.py`에서 관리합니다. 내부 계산·본문 검증 모델은 공개 응답과 분리되어 있습니다.

```sh
python_api/.venv/bin/python -m pytest -q python_api/tests tools
python_api/.venv/bin/ruff check python_api/app python_api/tests python_api/tools tools
node .project/_tools/project-dashboard.mjs check
```

내부 규칙·출처 관리 절차는 [Python 전용 작업 안내](../docs/python-only.md)와 [계산 규칙 관리](docs/source-rules.md)를 따릅니다. 설정·인증·키·로그·개인 입력·사용량 기록은 배포하지 않습니다.

## 소셜 로그인

카카오·구글·네이버 로그인 API를 Swagger의 **소셜 로그인 · 카카오·구글·네이버** 그룹에서 확인합니다. 로그인 시작·콜백·신규회원 생성·Bearer 토큰·내정보·갱신·로그아웃을 제공합니다. 기존 환경은 `./woonari config migrate-api`, 새 환경은 `./woonari auth init`으로 Python 설정을 준비하고 `./woonari auth status`로 설정 여부를 확인합니다. 신규 인증 표 생성은 관리 명령 `./woonari db init-auth`를 사용합니다. 로컬 네이버 실제 로그인은 확인했으며 카카오·구글과 운영 인증 활성화는 별도 준비가 필요합니다. [설정과 호출 가이드](../docs/social-login.md)

**회원 사주 정보** 그룹의 `GET/PUT/PATCH /v1/auth/me/birth`로 본인의 생년월일·태어난 시/분·성별·양력/음력·윤달 정보를 관리합니다. Bearer 인증이 필요하며 PUT은 최초 저장·전체 교체, PATCH는 저장값의 일부 수정입니다. [입력 예시와 검증 규칙](../docs/social-login.md#회원-사주-정보-저장수정)을 참고하세요.

CR-038의 브라우저 쿠키 API `/v1/auth/browser/me/profiles`는 가족·지인의 관계·별칭·사주를 회원 소유로 저장·조회합니다. `/{profile_id}`는 상세/전체 수정, `/{profile_id}/saju`는 저장된 해당 사주의 만세력입니다. 본인 등록 후 사용할 수 있고 다른 회원의 프로필은404입니다. 기존 본인/Bearer 계약과 계산을 유지합니다. 저장 후 요약 보기와 수정·추가·선택 화면, 요청 형식은 [회원 사주 안내](../docs/member-saju.md)를 참고하세요.
