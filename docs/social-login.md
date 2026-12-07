# 소셜 로그인 API

카카오·구글·네이버의 로그인 시작, 회원 생성, 토큰 발급·갱신, 내 정보 조회와 로그아웃을 제공합니다. 프론트의 로그인 버튼은 [브라우저 로그인](browser-login.md)을 사용합니다. 실제 앱 키 입력과 제공자 계정 로그인 확인은 별도로 필요합니다.

이 문서는 `WOONARI_AUTH_ENABLED=true`인 환경용입니다. CR-028의 공개 Lambda는
`false`로 설정하여 로그인 실행·회원 API를 등록하지 않습니다. 브라우저용 제공자 상태와 익명 세션 조회만 공개해 프론트에서 준비 상태를 표시합니다.
운세 화면은 로그인 없이 사용하며 소셜 로그인 연결 완료를 뜻하지 않습니다.
[현재 공개 배포 구성](lambda-deployment.md)을 참고하세요.

## 설정

기존 `.local` 설정으로 API를 실행하던 환경은 먼저 전체 설정을 이전합니다.

```sh
./woonari config migrate-api
./woonari auth status
```

새 환경은 `./woonari auth init`으로 `python_api/.env`를 만든 뒤 소셜 로그인·AI·DB 값을 입력합니다. `auth init`은 소셜 설정만 준비하므로 기존 AI·DB 설정이 있다면 전체 이전을 먼저 진행하세요. 이미 있는 `.env`는 덮어쓰지 않습니다.

앱 설정은 `python_api/.env`에 입력하며 Python의 `app.config.Settings`가 직접 읽습니다. 파일 권한은600이며 Git·채팅에 키 값을 넣지 마세요. 배포 서버도 같은 항목을 사용하고, 별도 비공개 파일은 절대 경로 `WOONARI_ENV_FILE`로 지정합니다. [로컬·배포 환경설정](python-runtime-config.md)을 참고하세요.

| 설정 | 값 |
|---|---|
| `AUTH_PUBLIC_BASE_URL` | API 주소, 기본 `http://127.0.0.1:9090` |
| `KAKAO_CLIENT_ID` | 카카오 REST API 키 |
| `KAKAO_CLIENT_SECRET` | 같은 REST API 키의 Client secret |
| `GOOGLE_CLIENT_ID` | Google 웹 애플리케이션 OAuth Client ID |
| `GOOGLE_CLIENT_SECRET` | 같은 Google 클라이언트의 secret |
| `NAVER_CLIENT_ID` | 네이버 로그인 애플리케이션 Client ID |
| `NAVER_CLIENT_SECRET` | 같은 네이버 애플리케이션의 secret |

각 콘솔에 다음 Redirect/Callback URI를 등록합니다.

| 제공자 | 로컬 콜백 URI |
|---|---|
| 카카오 | `http://127.0.0.1:9090/v1/auth/kakao/callback` |
| 구글 | `http://127.0.0.1:9090/v1/auth/google/callback` |
| 네이버 | `http://127.0.0.1:9090/v1/auth/naver/callback` |

카카오는 로그인 사용 설정과 프로필 동의 항목을, Google은 웹 애플리케이션 자격증명·동의 화면을, 네이버는 로그인 애플리케이션과 프로필 제공 항목을 준비합니다. 네이버는 최신 OIDC 경로를 사용합니다. 닉네임·이메일 동의를 받지 못해도 제공자 고유 ID로 로그인합니다. [공식 문서 근거](social-login-sources.md)

`localhost`를 사용할 경우 BASE URL·등록한 콜백·최종 브라우저 주소를 같은 호스트로 통일하세요. 브라우저용 로컬 네이버 로그인은 시작 전에 BASE URL의 고정 loopback API와 프론트로 맞춥니다. 현재 BASE URL이127.0.0.1이면 localhost 화면에서 시작해도 실제 콜백/완료 화면은127.0.0.1을 사용합니다. 운영은 공개 HTTPS 주소와 세 제공자의 Client ID·secret 6개를 모두 설정해야 시작할 수 있습니다. BASE URL에는 경로·query·fragment를 붙이지 않습니다. 실제 운영 배포와 제공자 계정 로그인은 아직 별도 검증이 필요합니다.

설정 후 `./woonari stop`과 `./woonari start`로 적용합니다. 미설정 제공자는 `503 social_not_configured`입니다. `configured: true`는 설정값 존재를 뜻하며 실제 로그인 성공을 뜻하지 않습니다.

## 호출 방법

[Swagger](http://127.0.0.1:9090/docs)의 **소셜 로그인 · 카카오·구글·네이버** 그룹을 사용합니다. `{provider}`는 `kakao`, `google`, `naver`이며 Swagger에는 각각 표시됩니다.

| 메서드 | 경로 | 기능 |
|---|---|---|
| GET | `/v1/auth/providers` | 설정 여부·호출 경로·콜백 주소 |
| GET | `/v1/auth/{provider}/authorize` | 로그인 URL 반환·브라우저 요청 쿠키 생성 |
| GET | `/v1/auth/{provider}/login` | 제공자 로그인 화면으로302 이동 |
| GET | `/v1/auth/{provider}/callback` | 로그인 완료·회원 생성·서비스 토큰 발급 |
| GET | `/v1/auth/me` | Bearer 토큰으로 내 회원 정보 조회 |
| POST | `/v1/auth/refresh` | 갱신 토큰으로 새 토큰 발급 |
| POST | `/v1/auth/logout` | 현재 로그인 세션 폐기 |
| GET | `/v1/auth/me/birth` | 내 생년월일시·성별·달력 정보 조회 |
| PUT | `/v1/auth/me/birth` | 내 사주 입력 최초 저장·전체 수정 |
| PATCH | `/v1/auth/me/birth` | 내 사주 입력 일부 수정 |

1. 브라우저 주소창에서 `http://127.0.0.1:9090/v1/auth/kakao/login`처럼 시작 주소를 엽니다.
2. 제공자에서 로그인·동의를 완료합니다. 같은 브라우저의 쿠키가 필요합니다.
3. 콜백 JSON에서 `access_token`, `refresh_token`, `user`를 받습니다. 토큰을 URL이나 공개 로그에 넣지 마세요.
4. `/v1/auth/me` 등에 `Authorization: Bearer <access_token>`을 사용합니다. Swagger **Authorize**에도 같은 토큰을 입력합니다.

Swagger에서 URL만 받을 때는 `/authorize`를 실행하고 반환된 `authorization_url`을 같은 브라우저에서 여세요. `/callback`은 제공자가 호출하는 경로이며 임의 code·state는 거절합니다. 위 API 방식으로 시작한 콜백은 JSON을 반환합니다. 프론트의 브라우저 로그인 방식은 검증된 쿠키를 설정하고 고정된 프론트 주소로 돌아갑니다. 임의 복귀 주소는 허용하지 않습니다.

## 토큰·회원

자체 토큰은 임의 문자열입니다. Access token은 최대30분, 리프레시 토큰의 유효기간은 최초 로그인부터48시간입니다. 갱신해도 최초48시간 기한은 연장되지 않습니다. `/refresh`에는 다음 본문을 보냅니다.

```json
{"refresh_token": "<refresh_token>"}
```

갱신 후 새 access/refresh token으로 교체합니다. 이전 갱신 토큰을 재사용하면 해당 세션을 폐기합니다. 로그아웃은 현재 Woonari 세션만 종료하고 다른 기기의 세션은 유지합니다.

`user`에는 회원 ID·닉네임·선택 이메일·이메일 확인 여부·제공자 목록·생성 시각을 제공합니다. 제공자 고유 ID·제공자 토큰은 반환하지 않습니다. 같은 제공자의 같은 ID는 기존 회원이며 이메일이 같아도 다른 제공자의 계정을 자동 병합하지 않습니다. 네이버 이메일은 인증 상태가 없어 `email_verified=false`입니다. 네이버 ID 토큰과 프로필 ID의 일치는 CR-034 로컬 실제 로그인에서 확인했습니다. 다른 제공자의 실제 계정 로그인은 별도 검증 대상입니다.

기존 운세 API의 `X-API-Key` 방식은 유지합니다. 소셜 로그인 시작·콜백에는 이 키를 요구하지 않고 내 정보·로그아웃에는 자체 Bearer 토큰을 사용합니다. 운세 API를 자동으로 회원 전용으로 바꾸지는 않습니다.

## 회원 사주 정보 저장·수정

Swagger의 **회원 사주 정보** 그룹에서 `GET`, `PUT`, `PATCH /v1/auth/me/birth`를 사용합니다. 세 API 모두 로그인 응답의 access token을 `Authorization: Bearer <access_token>`으로 보냅니다. 회원 ID는 요청에서 받지 않으며, 토큰으로 확인한 본인의 정보만 조회·수정합니다.

아직 저장한 정보가 없으면 GET은 다음과 같이 응답합니다.

```json
{"birth": null, "updated_at": null}
```

최초 저장하거나 전체 값을 교체할 때는 PUT에 다음 본문을 보냅니다. `hour`와 `minute`는 한국시간 기준이며 `gender`는 `male` 또는 `female`, `calendar`는 `solar` 또는 `lunar`입니다.

```json
{
  "year": 1974,
  "month": 3,
  "day": 2,
  "hour": 8,
  "minute": 30,
  "gender": "male",
  "calendar": "solar",
  "leap_month": false
}
```

성공 응답은 `birth`에 저장한 입력값, `updated_at`에 마지막 저장 시각(Unix 초)을 반환합니다. PUT은 전체 교체입니다. 생략 가능한 `minute`, `calendar`, `leap_month`는 각각 `0`, `solar`, `false`가 되므로 기존 일부 값을 유지하려면 PATCH를 사용하세요.

예를 들어 분만0분으로 수정하려면 PATCH에 다음과 같이 보냅니다.

```json
{"minute": 0}
```

PATCH는 보낸 항목만 기존 값과 합쳐 검증합니다. `0`과 `false`도 적용하며 생략한 항목을 유지합니다. 빈 객체나 `null` 값은422로 거절합니다. 저장하기 전 PATCH는 `404 birth_profile_not_found`이므로 먼저 PUT으로 저장하세요. 날짜·달력·윤달을 바꿀 때는 관련 항목을 함께 보내야 합니다.

양력의 실제 날짜와 음력·윤달의 존재를 기존 만세력으로 확인합니다. 입력 범위는1900~2050년이지만 양력으로 변환한 생일이 한국시간 오늘 이후이면 `422 future_birth_date`입니다. 잘못된 날짜·존재하지 않는 음력/윤달 등도422이며, 검증에 실패하면 기존 저장값을 유지합니다. 음력 날짜는 양력으로 덮어쓰지 않고 입력한 `year`, `month`, `day`, `calendar`, `leap_month`를 그대로 보관합니다.

저장·수정 자체는 AI를 호출하지 않습니다. 운세를 요청할 때는 GET으로 받은 `birth`를 기존 운세 API 요청의 `birth`에 넣습니다. 저장 정보가 운세 요청에 자동 적용되는 방식은 아닙니다. 실제 소셜 계정 로그인 확인은 앱 키 설정 후 진행한다는 기존 상태를 유지합니다.

## DB·검증

API 런타임은 Python 설정의 `WOONARI_DB_BACKEND=mysql`과 `WOONARI_DB_*`로 MySQL `woonari`에 직접 접속하며 TLS 인증서와 호스트명을 검증합니다. 시작 시 인증 스키마를 읽기 전용으로 확인하고 AI 클라이언트를 준비합니다. 신규 설치와 기존 인증 표에서의 확장은 관리 명령 `./woonari db init-auth`로 다음 인증 전용 표7개를 생성·검증합니다. 이 관리 명령도 Python Settings의 동일한 전용 DB 설정·TLS 연결을 사용하며 기존 전용 Secrets Manager는 명시적인 설정 이관·다른 관리 작업에 보존합니다.

- `woonari_auth_users`
- `woonari_auth_identities`
- `woonari_auth_sessions`
- `woonari_auth_used_refresh`
- `woonari_auth_states`
- `woonari_auth_birth_profiles` — 회원별 사주 입력 정보
- `woonari_auth_saju_profiles` — 회원 소유 가족·지인의 관계·별칭·사주 입력 정보

회원 사주와 가족·지인은 별도 표에 저장하며 기존 회원·세션·본인 사주를 초기화하지 않습니다. 런타임은 스키마를 검증하며 자동 변경하지 않습니다. 과거 회원을 가져오거나 기존 운세 자료를 바꾸지 않습니다. 독립 개발·테스트용 SQLite는 상태 경로의 `auth/`에 저장하며 로컬 기본 경로는 `.local/woonari/auth/`입니다. 기존 v1(5개 표)·v2(6개 표) DB는 정확한 스키마를 검증하고 데이터를 보존해 v3으로 확장합니다. 운영은 SQLite를 허용하지 않으며 MySQL 실패 시 SQLite로 대체하지 않습니다.

제공자 토큰은 저장하지 않고 자체 토큰은 해시만 저장합니다. State는10분 유효·브라우저/제공자 바인딩·일회성을 적용합니다. PKCE를 사용하며 Google·Naver ID 토큰의 서명·발급자·대상·만료·nonce를 검증합니다. 외부 오류 원문·키를 응답에 넣지 않습니다. 공식 실행기는 인증 코드가 포함될 수 있는 접근 로그를 출력하지 않습니다.

## CR-035 회원 화면과 브라우저 갱신

브라우저 로그인 성공은 고정 프론트의 `/my-saju.html?login=success`로 돌아옵니다. 저장한 사주가 없으면 이 페이지에서 등록을 완료해야 하며, 저장 후 본인의 만세력을 확인하고 수정할 수 있습니다. 회원 생년월일 입력 화면은 [내 사주·만세력 안내](member-saju.md)를 참고하세요.

브라우저는 access와 refresh를 API의 HttpOnly 쿠키에만 보관합니다. 액세스 만료 후48시간 안에서는 세션 조회에서 받은 CSRF 확인값으로 `/v1/auth/browser/refresh`를 요청해 회전하며, 최초48시간이 지나면 다시 소셜 로그인합니다. 인증된 사주 변경 요청은 해당 액세스 쿠키에 묶인 CSRF로 보호합니다. 기존 Bearer API의 요청 형식과 갱신 재사용 차단도 유지합니다.
