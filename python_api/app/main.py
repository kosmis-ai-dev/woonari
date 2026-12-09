"""T-004: transport only; calculation and generation are separately testable."""

import secrets
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path as FilePath
from typing import Annotated

from fastapi import APIRouter, Body, Depends, FastAPI, Header, Path, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.ai import Interpreter, OpenAIInterpreter, validate_interpretation
from app.ai_quota import DailyAIQuota
from app.auth_browser import browser_access, browser_auth_router, session_cookie_name
from app.auth_models import AuthUser
from app.auth_router import MEMBER_BIRTH_TAG, social_auth_router
from app.auth_router import TAG as AUTH_TAG
from app.auth_service import AuthService
from app.auth_settings import AuthSettings, auth_settings_from_python, validate_production_auth
from app.calendar import calculate_saju
from app.config import Settings, get_settings
from app.errors import DomainError
from app.fortunes import analyze, catalog
from app.legacy_catalog import services
from app.manse_mysql import manse_read_session
from app.manse_store import get_manse_store
from app.models import (
    FortuneKind,
    FortuneRequest,
    SajuPreviewPairRequest,
    SajuPreviewRequest,
    SajuRequest,
)
from app.production import build_mysql_runtime, production_state_root, verify_production_store
from app.public_catalog import (
    PublicServiceCatalog,
    available_services,
    calculation_request,
    public_service,
)
from app.public_errors import public_error
from app.public_models import PublicFortuneResponse, PublicSajuPreviewPair, PublicSajuResult
from app.public_results import fortune_response, saju_result, service_response
from app.service_engine import analyze_service, handlers, service_catalog, service_metadata
from app.service_models import ServiceRequest
from app.service_offerings import (
    SERVICE_TAG,
    service_offering_description,
    service_operation_tag,
)
from app.swagger_guide import (
    DESCRIPTION,
    ERROR_RESPONSES,
    READY_TAG,
    SAJU_EXAMPLES,
    SAJU_PREVIEW_EXAMPLES,
    TAGS,
    WAITING_KINDS,
    WAITING_TAG,
    fortune_description,
    fortune_examples,
    generic_examples,
)

_MEMBER_BEARER = HTTPBearer(auto_error=False, description="로그인에서 발급받은 access_token입니다. 운영 화면은 안전한 세션 쿠키를 사용합니다.")


async def require_member(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_MEMBER_BEARER)]
) -> AuthUser:
    """CR-041 / T-067: reject every computation before calculation or AI work."""
    service = request.app.state.auth_service
    if service is None:
        raise DomainError("login_unavailable", "로그인을 준비하고 있어요. 잠시 후 다시 확인해 주세요.", 503)
    if credentials is not None:
        return await service.me(credentials.credentials)
    # OAC signs the origin request with AWS SigV4 Authorization. It is not a
    # member token and must not prevent the cookie/Origin/CSRF flow.
    authorization = request.headers.get("authorization", "")
    if authorization.split(" ", 1)[0].lower() == "bearer":
        raise DomainError("unauthorized", "유효한 로그인 토큰이 필요합니다.", 401)
    if not request.cookies.get(session_cookie_name(service.settings.secure_cookie)):
        raise DomainError("unauthorized", "운세를 보려면 먼저 로그인해 주세요.", 401)
    return await service.me(browser_access(request, write=True))


def _computation_path(path: str) -> bool:
    return path == "/v1/saju" or path.startswith(("/v1/saju/", "/v1/fortunes/", "/v1/un/"))


def _preview_profile(service_id: str) -> str:
    core = service_id if service_id in {kind.value for kind in FortuneKind} else None
    if core is None:
        item = next((entry for entry in services() if entry["id"] == service_id), None)
        if item is None:
            raise DomainError("unknown_service", "등록되지 않은 운세 서비스입니다.", 404)
        core = item.get("api_kind")
        if core is None:
            registered = handlers().get(service_id)
            profile = registered[1].get("calculation_profile", "dotong") if registered else "dotong"
            if profile not in {"dotong", "today_inline"}:
                raise DomainError("preview_unavailable", "이 운세의 만세력을 확인할 수 없습니다.", 503)
            return profile
    return "today_inline" if core in {"daily", "weekly", "monthly"} else "dotong"


def get_interpreter(request: Request) -> Interpreter:
    return request.app.state.interpreter


def authorize(
    request: Request,
    x_api_key: Annotated[
        str | None,
        Header(description="API_KEY 설정 시에만 입력합니다. 로컬 기본 설정에서는 비워두세요."),
    ] = None,
):
    expected = request.app.state.settings.api_key
    if expected and expected.get_secret_value():
        if not x_api_key or not secrets.compare_digest(
            x_api_key.encode(), expected.get_secret_value().encode()
        ):
            raise DomainError("unauthorized", "유효한 X-API-Key가 필요합니다.", 401)


def _default_interpreter(settings: Settings, *, reserve_call=None) -> Interpreter:
    if settings.ai_provider == "bedrock":
        from app.bedrock import BedrockInterpreter

        invoker = None
        if (
            settings.bedrock_auth_mode == "api_key"
            and settings.aws_bearer_token_bedrock.get_secret_value()
            and settings.bedrock_model_id and settings.bedrock_region
            and settings.bedrock_account_id
        ):
            from app.bedrock_transport import make_bedrock_api_key_invoker

            invoker = make_bedrock_api_key_invoker(settings, reserve_call=reserve_call)
        return BedrockInterpreter(settings, invoker=invoker, reserve_call=reserve_call)
    return OpenAIInterpreter(settings)


def create_app(
    settings: Settings | None = None,
    *,
    interpreter_factory: Callable[[Settings], Interpreter] | None = None,
    ai_quota: DailyAIQuota | None = None,
    auth_settings: AuthSettings | None = None,
    auth_store=None,
    oauth_gateway=None,
    auth_clock: Callable[[], int] | None = None,
) -> FastAPI:
    configuration = settings if settings is not None else get_settings()
    social_configuration = auth_settings if auth_settings is not None else auth_settings_from_python(configuration)
    validate_production_auth(configuration, social_configuration)
    production = configuration.woonari_env == "production"
    uses_mysql = configuration.woonari_db_backend == "mysql"
    if production and not uses_mysql:
        raise RuntimeError("운영 환경은 WOONARI_DB_BACKEND=mysql 설정이 필요합니다.")
    if production or uses_mysql:
        from app.auth_store import MySQLAuthStore

        if auth_store is not None and not isinstance(auth_store, MySQLAuthStore):
            raise RuntimeError("운영 회원 저장소는 명시적인 MySQL 연결이 필요합니다.")
        state_root = production_state_root(configuration)
        if auth_store is None:
            auth_store = build_mysql_runtime(configuration)
    else:
        state_root = configuration.woonari_state_dir or FilePath(__file__).resolve().parents[2] / ".local/woonari"
        if not state_root.is_absolute():
            raise RuntimeError("Woonari 상태 저장 경로는 절대 경로여야 합니다.")

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        interpreter = None
        try:
            if production or uses_mysql:
                await run_in_threadpool(verify_production_store, application.state.auth_store)
            interpreter = (
                interpreter_factory(application.state.settings) if interpreter_factory
                else _default_interpreter(
                    application.state.settings, reserve_call=application.state.ai_quota.reserve
                )
            )
            application.state.interpreter = interpreter
            # Providers and route aliases share the same persistent daily ledger.
            if hasattr(interpreter, "reserve_call"):
                interpreter.reserve_call = application.state.ai_quota.reserve
            yield
        finally:
            try:
                if interpreter is not None:
                    await interpreter.close()
            finally:
                if application.state.auth_service is not None:
                    await application.state.auth_service.gateway.close()

    application = FastAPI(
        title="운세 API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None if configuration.woonari_request_payload_hash else "/docs",
        description=DESCRIPTION,
        openapi_tags=[
            *TAGS,
            *([
                {"name": AUTH_TAG, "description": "카카오·구글·네이버 로그인, 회원 정보와 로그인 세션을 관리합니다."},
                {"name": MEMBER_BIRTH_TAG, "description": "로그인한 본인의 생년월일·태어난 시각·성별·양력/음력·윤달 정보를 저장하고 수정합니다."}
            ] if configuration.woonari_auth_enabled else [])
        ],
        swagger_ui_parameters={
            "docExpansion": "list",
            "defaultModelsExpandDepth": 0,
            "filter": True,
            "displayRequestDuration": True,
        },
    )
    application.state.settings = configuration
    if ai_quota is None and configuration.ai_quota_backend == "dynamodb":
        raise RuntimeError("공유 AI 한도 저장소는 전용 실행 연결을 명시적으로 주입해야 합니다.")
    application.state.ai_quota = ai_quota if ai_quota is not None else DailyAIQuota(
        state_root / "ai/usage.sqlite3", private_root=state_root,
        limit=application.state.settings.ai_daily_call_limit,
    )
    from app.auth_providers import SocialOAuthGateway
    from app.auth_store import SQLiteAuthStore

    application.state.auth_store = auth_store if auth_store is not None else SQLiteAuthStore(state_root / "auth/auth.sqlite3")
    application.state.auth_settings = social_configuration
    application.state.auth_service = AuthService(
        social_configuration,
        application.state.auth_store,
        oauth_gateway if oauth_gateway is not None else SocialOAuthGateway(),
        clock=auth_clock
    ) if configuration.woonari_auth_enabled else None

    if configuration.woonari_cors_origins:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=list(configuration.woonari_cors_origins),
            allow_credentials=True,
            allow_methods=["GET", "HEAD", "POST", "PUT", "PATCH", "OPTIONS"],
            allow_headers=["Content-Type", "X-API-Key", "X-Amz-Content-Sha256", "Authorization", "X-Woonari-CSRF"],
            max_age=600,
        )

    if configuration.woonari_request_payload_hash:
        @application.get("/docs", include_in_schema=False)
        def signed_payload_docs():
            page = get_swagger_ui_html(
                openapi_url=application.openapi_url,
                title="운세 API · Swagger",
                swagger_ui_parameters=application.swagger_ui_parameters,
            ).body.decode("utf-8")
            interceptor = """requestInterceptor: async function(request) {
              const body = request.body == null ? '' : request.body;
              if (typeof body !== 'string') throw new Error('JSON 요청 본문만 지원합니다.');
              const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
              request.headers['x-amz-content-sha256'] = Array.from(new Uint8Array(digest))
                .map(value => value.toString(16).padStart(2, '0')).join('');
              return request;
            },"""
            return HTMLResponse(page.replace("SwaggerUIBundle({", "SwaggerUIBundle({\n" + interceptor, 1))

    @application.middleware("http")
    async def auth_privacy(request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/v1/auth/") or _computation_path(request.url.path):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Pragma"] = "no-cache"
            response.headers["Referrer-Policy"] = "no-referrer"
        return response

    @application.exception_handler(DomainError)
    async def domain_error(request: Request, exc: DomainError):
        status, content = public_error(exc)
        headers = {"WWW-Authenticate": "Bearer"} if status == 401 and (request.url.path.startswith("/v1/auth/") or _computation_path(request.url.path)) else None
        return JSONResponse(status_code=status, content=content, headers=headers)

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Do not echo supplied birth data, input text or credentials into error responses.
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "invalid_request",
                    "message": "입력값을 확인해 주세요.",
                    "fields": [
                        {"location": list(e["loc"]), "message": e["msg"], "type": e["type"]}
                        for e in exc.errors()
                    ],
                }
            },
        )

    @application.get(
        "/health", tags=["서버 상태"], summary="서버 상태 확인",
        description="AI 설정 여부를 확인합니다. ai_configured는 선택한 제공자의 필수 설정 유무이며, 실제 모델 호출·AWS 권한 검증 완료 여부는 아닙니다.",
    )
    def health():
        configuration = application.state.settings
        missing_settings = []
        if configuration.ai_provider == "bedrock":
            if not configuration.bedrock_model_id.strip():
                missing_settings.append("BEDROCK_MODEL_ID")
            if not configuration.bedrock_region.strip():
                missing_settings.append("BEDROCK_REGION")
            if configuration.bedrock_auth_mode == "api_key" and not configuration.bedrock_account_id:
                missing_settings.append("BEDROCK_ACCOUNT_ID")
            if (
                configuration.bedrock_auth_mode == "api_key" and interpreter_factory is None
                and not configuration.aws_bearer_token_bedrock.get_secret_value()
            ):
                missing_settings.append("AWS_BEARER_TOKEN_BEDROCK")
        else:
            if not (
                configuration.openai_api_key
                and configuration.openai_api_key.get_secret_value().strip()
            ):
                missing_settings.append("OPENAI_API_KEY")
            if not configuration.openai_model.strip():
                missing_settings.append("OPENAI_MODEL")
        return {
            "status": "ok",
            "calendar_backend": get_manse_store().backend,
            "ai_provider": configuration.ai_provider,
            "bedrock_auth_mode": configuration.bedrock_auth_mode if configuration.ai_provider == "bedrock" else None,
            "ai_daily_call_limit": application.state.ai_quota.limit,
            "ai_configured": not missing_settings,
            "ai_missing_settings": missing_settings,
        }

    router = APIRouter(prefix="/v1", dependencies=[Depends(authorize)])
    computations = APIRouter(dependencies=[Depends(require_member)])

    @router.get(
        "/ai-usage", tags=["시작 안내"], summary="AI 일일 사용량 · 한국시간 최대 100회",
        description="Woonari의 AI 호출 시도 사용량입니다. 한국시간 매일 00:00 기준이며 실제 전송 이후 오류도 차감합니다. 계산 요청은 차감하지 않습니다.",
    )
    def ai_usage():
        return application.state.ai_quota.status()

    @router.get(
        "/fortunes", response_model=PublicServiceCatalog, tags=["시작 안내"],
        summary="운세 종류와 호출 경로", description="현재 제공하는 기본 운세의 이름과 입력 정보를 확인합니다.",
    )
    def fortunes():
        items = [public_service(item, core=True) for item in available_services(service_catalog()) if item.get("api_kind")]
        return PublicServiceCatalog(count=len(items), items=items)

    @router.get(
        "/un-services", response_model=PublicServiceCatalog, tags=["시작 안내"],
        summary="전체 콘텐츠와 입력 안내", description="현재 결과를 제공하는 콘텐츠의 호출 경로와 추가 입력입니다.",
    )
    def python_services():
        items = [public_service(item) for item in available_services(service_catalog())]
        return PublicServiceCatalog(count=len(items), items=items)

    async def run_service(service_id: str, body: ServiceRequest, interpreter: Interpreter):
        result = await run_in_threadpool(analyze_service, service_id, calculation_request(body))
        if result.unresolved_dependencies or not (result.ready_for_ai or result.calculation_only):
            raise DomainError("result_unavailable", "현재 이 요청의 결과를 제공할 수 없습니다.", 503)
        if not body.include_ai:
            return service_response(result)
        if result.calculation_only:
            raise DomainError("ai_not_applicable", "이 서비스는 계산 전용입니다. include_ai=false로 실행하세요.")
        interpretation = validate_interpretation(await interpreter.interpret(result), result)
        return service_response(result, interpretation)

    def make_service_endpoint(service_id: str, samples: dict):
        async def endpoint(
            body: Annotated[ServiceRequest, Body(openapi_examples=samples)],
            interpreter: Annotated[Interpreter, Depends(get_interpreter)],
        ):
            return await run_service(service_id, body, interpreter)

        return endpoint

    for original in services():
        item = service_metadata(original["id"])
        metadata = item["python_parameters"]
        calculation_ready = item["status"] in {"ready", "calculation_only"} and item["python_implemented"]
        calculation_only = bool(metadata.get("calculation_only"))
        ready = calculation_ready and not calculation_only
        public_item = public_service(item)
        sample = {
            "target_date": "2027-01-01" if item.get("api_kind") == "yearly" else "2026-11-18",
            "parameters": public_item.parameter_examples, "include_ai": ready,
        }
        if metadata.get("requires_birth") or item.get("api_kind"):
            sample["birth"] = {
                "year": 1990, "month": 5, "day": 17, "hour": 14, "minute": 30,
                "gender": "male", "calendar": "solar",
            }
        if metadata.get("requires_partner") or item.get("api_kind") == "compatibility":
            sample["partner"] = {
                "year": 1992, "month": 7, "day": 15, "hour": 12, "minute": 0,
                "gender": "female", "calendar": "solar",
            }
        samples = {"recommended": {
            "summary": "AI 본문 생성" if ready else "계산 전용 실행" if calculation_only and calculation_ready else "계산·자료 진단만 확인",
            "value": sample,
        }}
        if ready:
            samples["calculation_only"] = {
                "summary": "계산만 확인 · AI 호출 없음", "value": {**sample, "include_ai": False},
            }
        descriptions = [
            f"**{item['name']}**",
            "Try it out → Examples → Execute로 실행합니다. content는 운세 본문, result는 계산 결과입니다."
        ]
        parameter_help = public_item.parameter_help
        if isinstance(parameter_help, dict):
            descriptions.extend(
                f"- `parameters.{key}`: {description}" for key, description in parameter_help.items()
            )
        elif isinstance(parameter_help, str):
            descriptions.append(parameter_help)
        if calculation_only:
            descriptions.append("계산 결과만 제공합니다. include_ai=false로 실행하세요.")
        path = f"/v1/un/{item['id']}"
        tag = service_operation_tag(
            path, ready=ready, calculation_only=calculation_only and calculation_ready,
        )
        if tag == SERVICE_TAG:
            descriptions.insert(0, service_offering_description(path))
        computations.add_api_route(
            f"/un/{item['id']}", make_service_endpoint(item["id"], samples), methods=["POST"],
            response_model=PublicFortuneResponse, include_in_schema=calculation_ready, summary=f"{item['name']} · {'AI 본문 생성' if tag == SERVICE_TAG else '계산·해석' if ready else '계산 전용' if calculation_only and calculation_ready else '현재 미지원'}",
            description="\n\n".join(descriptions),
            tags=[tag],
            operation_id=f"run_python_un_{item['id'].replace('-', '_')}", responses=ERROR_RESPONSES,
        )

    @computations.post(
        "/un/{service_id}", response_model=PublicFortuneResponse, include_in_schema=False,
    )
    async def python_un(
        service_id: str, body: ServiceRequest,
        interpreter: Annotated[Interpreter, Depends(get_interpreter)],
    ):
        return await run_service(service_id, body, interpreter)

    @computations.post(
        "/saju",
        response_model=PublicSajuResult,
        tags=["사주 계산"],
        summary="사주팔자 계산 · 양력/음력 변환",
        responses={code: ERROR_RESPONSES[code] for code in (401, 403, 422, 503)},
        description="로그인 후 운세 생성 전에 사주팔자를 확인합니다. **Try it out → Examples → Execute**로 실행하세요. AI 키가 필요하지 않습니다. 결과의 `pillars`에서 `hangul`을 보면 한글 간지를 확인할 수 있습니다.",
    )
    def saju(body: Annotated[SajuRequest, Body(openapi_examples=SAJU_EXAMPLES)]):
        return saju_result(calculate_saju(body.birth, profile=body.calculation_profile))

    @computations.post(
        "/saju/preview", response_model=PublicSajuResult, tags=["사주 계산"],
        summary="선택한 운세 기준으로 만세력 미리보기", responses=ERROR_RESPONSES,
        description="로그인 후 선택한 운세와 같은 기준으로 만세력과 오행을 먼저 확인합니다. AI를 호출하거나 일일 한도를 차감하지 않습니다."
    )
    def saju_preview(
        request: Request, body: Annotated[SajuPreviewRequest, Body(openapi_examples=SAJU_PREVIEW_EXAMPLES)]
    ):
        profile = _preview_profile(body.service_id)
        with manse_read_session():
            request.app.state.auth_service._validate_member_birth(body.birth)
            result = calculate_saju(body.birth, profile=profile)
        return saju_result(result)

    @computations.post(
        "/saju/preview-pair", response_model=PublicSajuPreviewPair, tags=["사주 계산"],
        summary="두 사람의 만세력 미리보기", responses=ERROR_RESPONSES,
        description="한 번의 요청으로 두 사람의 만세력과 오행을 먼저 확인합니다. AI 호출 한도를 사용하지 않습니다."
    )
    def saju_preview_pair(request: Request, body: SajuPreviewPairRequest) -> PublicSajuPreviewPair:
        profile = _preview_profile(body.service_id)
        auth = request.app.state.auth_service
        with manse_read_session():
            auth._validate_member_birth(body.birth)
            auth._validate_member_birth(body.partner)
            own = calculate_saju(body.birth, profile=profile)
            partner = calculate_saju(body.partner, profile=profile)
        return PublicSajuPreviewPair(saju=saju_result(own), partner_saju=saju_result(partner))

    async def run_fortune(
        kind: FortuneKind,
        body: FortuneRequest,
        interpreter: Annotated[Interpreter, Depends(get_interpreter)],
    ):
        result = await run_in_threadpool(analyze, kind, body)
        if not result.ready_for_ai:
            raise DomainError("result_unavailable", "현재 이 요청의 결과를 제공할 수 없습니다.", 503)
        if not body.include_ai:
            return fortune_response(result)
        interpretation = validate_interpretation(await interpreter.interpret(result), result)
        return fortune_response(result, interpretation)

    def make_fortune_endpoint(kind: FortuneKind):
        async def endpoint(
            body: Annotated[FortuneRequest, Body(openapi_examples=fortune_examples(kind))],
            interpreter: Annotated[Interpreter, Depends(get_interpreter)],
        ):
            return await run_fortune(kind, body, interpreter)

        return endpoint

    # Register concrete routes before the parameterized compatibility route.
    for item in catalog():
        kind = FortuneKind(item["id"])
        waiting = kind in WAITING_KINDS
        computations.add_api_route(
            f"/fortunes/{kind.value}",
            make_fortune_endpoint(kind),
            methods=["POST"], include_in_schema=not waiting,
            response_model=PublicFortuneResponse,
            summary=f"{item['name']} · {'조회키 진단 전용' if waiting else 'AI 본문 생성'}",
            description=fortune_description(kind),
            tags=[WAITING_TAG if waiting else READY_TAG],
            operation_id=f"test_fortune_{kind.value}",
            responses=ERROR_RESPONSES,
        )

    @computations.post(
        "/fortunes/{kind}",
        response_model=PublicFortuneResponse,
        tags=["공통 호출"],
        summary="공통 운세 호출 · kind로 운세 선택",
        responses=ERROR_RESPONSES,
        description="기존 통합 경로입니다. 처음에는 위의 한글 운세별 테스트 항목을 사용하세요. Examples를 바꾼 후 **kind도 해당 코드로 직접 선택**해야 합니다.\n\n"
        + " / ".join(f"{x['id']}={x['name']}" for x in catalog() if FortuneKind(x["id"]) not in WAITING_KINDS),
    )
    async def fortune(
        kind: Annotated[
            FortuneKind,
            Path(
                title="운세 종류",
                description="운세 코드입니다. 한글 이름은 위 설명과 개별 테스트 항목을 참고하세요.",
            ),
        ],
        body: Annotated[FortuneRequest, Body(openapi_examples=generic_examples())],
        interpreter: Annotated[Interpreter, Depends(get_interpreter)],
    ):
        return await run_fortune(kind, body, interpreter)

    if configuration.woonari_auth_enabled:
        application.include_router(social_auth_router())
    application.include_router(browser_auth_router(enabled=configuration.woonari_auth_enabled))
    router.include_router(computations)
    application.include_router(router)
    return application


class LazyASGIApp:
    """Resolve Python deployment settings on ASGI startup, not module import."""

    def __init__(self, factory: Callable[[], FastAPI] | None = None):
        self.factory = factory
        self.application: FastAPI | None = None

    async def __call__(self, scope, receive, send):
        if self.application is None:
            self.application = (self.factory or create_app)()
        await self.application(scope, receive, send)


app = LazyASGIApp()
