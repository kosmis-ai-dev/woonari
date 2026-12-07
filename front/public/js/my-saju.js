/** CR-035 / T-058: owner-only birth registration and calculated Manse data. */
import { brandMark } from "./brand.js";
import { AuthApiError, createAuthClient, startFrontend } from "./auth-api.js";
import { createAuthUI } from "./auth-ui.js";
import { createMemberBirthForm, readMemberBirth } from "./member-form.js";
const MASCOT = new URL("../images/mascot.png", import.meta.url).href;

function node(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

export function renderMemberSaju(saju, document = globalThis.document) {
  const columns = [["year", "태어난 해"], ["month", "태어난 달"], ["day", "태어난 날"], ["hour", "태어난 시각"]];
  const elements = [["wood", "나무"], ["fire", "불"], ["earth", "흙"], ["metal", "금속"], ["water", "물"]];
  if (!saju || typeof saju.solar_birth !== "string" || !saju.solar_birth.trim() || !saju.lunar_birth
    || ["year", "month", "day"].some((key) => !Number.isInteger(saju.lunar_birth[key]))
    || typeof saju.lunar_birth.leap_month !== "boolean"
    || columns.some(([key]) => typeof saju.pillars?.[key]?.hangul !== "string" || !saju.pillars[key].hangul.trim())
    || elements.some(([key]) => !Number.isInteger(saju.elements?.[key]) || saju.elements[key] < 0)) {
    throw new AuthApiError("만세력 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  }
  const card = node(document, "section", "member-manse-card");
  card.append(node(document, "h2", "", "내 만세력"));
  const solar = saju.solar_birth.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  card.append(node(document, "p", "member-converted-date", solar
    ? `양력 ${solar[1]}년 ${Number(solar[2])}월 ${Number(solar[3])}일 ${solar[4]}:${solar[5]} · 한국시간`
    : `양력 ${saju.solar_birth}`));
  const lunar = saju.lunar_birth;
  card.append(node(document, "p", "member-converted-date", `음력 ${lunar.year}년 ${lunar.month}월 ${lunar.day}일 · ${lunar.leap_month ? "윤달" : "일반 달"}`));
  const pillars = node(document, "dl", "pillar-grid member-pillars");
  for (const [key, title] of columns) {
    const item = node(document, "div");
    item.append(node(document, "dt", "", title), node(document, "dd", "", saju.pillars[key].hangul));
    pillars.append(item);
  }
  card.append(pillars, node(document, "h3", "member-small-title", "다섯 가지 기운의 구성"));
  const counts = node(document, "dl", "member-element-counts");
  for (const [key, title] of elements) {
    const item = node(document, "div");
    item.append(node(document, "dt", "", title), node(document, "dd", "", saju.elements[key]));
    counts.append(item);
  }
  card.append(counts);
  const details = node(document, "details", "reading-details member-manse-details");
  details.append(node(document, "summary", "", "한자와 계산 상세 보기"));
  const list = node(document, "dl", "result-values");
  for (const [key, title] of columns) {
    list.append(node(document, "dt", "", title), node(document, "dd", "", saju.pillars[key].hanja || "—"));
  }
  list.append(node(document, "dt", "", "일간"), node(document, "dd", "", saju.day_master || "—"));
  details.append(list);
  card.append(details);
  return card;
}

export function createMemberPage({ container, document = globalThis.document, client,
  onLogin = () => {}, onSessionExpired = () => {}, onVerifiedSession = () => {} } = {}) {
  const title = node(document, "h1", "member-title", "내 사주·만세력");
  const status = node(document, "p", "member-status", "로그인 상태를 확인하고 있어요.");
  status.setAttribute("role", "status");
  const error = node(document, "p", "auth-error member-error"); error.hidden = true;
  error.setAttribute("role", "alert"); error.setAttribute("tabindex", "-1");
  const guest = node(document, "section", "member-guest"); guest.hidden = true;
  const login = node(document, "button", "btn btn-primary", "로그인하기"); login.type = "button";
  guest.append(node(document, "p", "reading-text", "로그인하면 내 사주 정보를 등록하고 만세력을 확인할 수 있어요."), login);
  const editor = node(document, "section", "member-editor"); editor.hidden = true;
  const editorTitle = node(document, "h2", "", "사주 정보 등록");
  const required = node(document, "p", "member-required", "로그인한 계정의 사주 정보를 먼저 등록해 주세요.");
  const form = createMemberBirthForm(document);
  editor.append(editorTitle, required, form.element, node(document, "p", "privacy-note", "내 계정에 저장하는 정보예요. 브라우저 저장소에는 보관하지 않아요."));
  const result = node(document, "div", "member-manse");
  const reload = node(document, "button", "btn btn-ghost member-reload", "저장된 정보 다시 확인"); reload.type = "button"; reload.hidden = true;
  const home = node(document, "a", "member-home-link", "운세 화면으로"); home.setAttribute("href", "/"); home.hidden = true;
  container.append(title, status, error, guest, editor, result, reload, home);
  let currentSession;
  let ownerId;
  let hasBirth = false;
  let revision = 0;
  let controller;
  let saving = false;

  function showError(value, fallback) {
    error.textContent = value instanceof AuthApiError || value.name === "MemberBirthError" ? value.message : fallback;
    error.hidden = false;
    error.focus();
  }
  function clearPrivateData() {
    form.fill(null); result.replaceChildren(); editor.hidden = true; home.hidden = true; hasBirth = false; ownerId = undefined;
  }
  function expire() {
    currentSession = undefined; clearPrivateData(); guest.hidden = false; home.hidden = false;
    status.textContent = "로그인 상태를 다시 확인해 주세요.";
    onSessionExpired();
  }
  async function load() {
    if (!currentSession?.authenticated) return;
    const requestRevision = ++revision;
    controller?.abort(); controller = new AbortController();
    const signal = controller.signal;
    error.hidden = true; reload.disabled = true; reload.hidden = false;
    editor.hidden = true; result.replaceChildren(); home.hidden = true;
    status.textContent = "저장된 정보를 확인하고 있어요.";
    try {
      const profile = await client.getBirth({ signal, ownerId });
      if (requestRevision !== revision) return;
      if (!profile || !(profile.birth === null || profile.birth && typeof profile.birth === "object" && !Array.isArray(profile.birth))) {
        throw new AuthApiError("저장된 정보를 확인하지 못했어요.", "invalid_member_result");
      }
      hasBirth = profile.birth !== null;
      form.fill(hasBirth ? readMemberBirth(profile.birth) : null);
      editor.hidden = false; required.hidden = hasBirth; home.hidden = !hasBirth;
      editorTitle.textContent = hasBirth ? "사주 정보 수정" : "사주 정보 등록";
      status.textContent = hasBirth ? "저장된 사주 정보를 확인하고 수정할 수 있어요." : "내 사주 정보를 등록하면 만세력이 바로 표시돼요.";
      if (hasBirth) {
        const calculated = await client.getSaju({ signal, ownerId });
        if (requestRevision !== revision) return;
        result.replaceChildren(renderMemberSaju(calculated, document));
      }
    } catch (value) {
      if (requestRevision !== revision || value.name === "AbortError") return;
      if (value.status === 401 && value.code !== "save_confirmation_required") expire();
      else if (value.code === "account_changed") { clearPrivateData(); status.textContent = "로그인한 회원이 바뀌었어요. 다시 확인해 주세요."; }
      showError(value, "저장된 정보를 확인하지 못했어요. 다시 확인해 주세요.");
    } finally { if (requestRevision === revision) reload.disabled = false; }
  }
  form.element.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || !currentSession?.authenticated || !ownerId) return;
    error.hidden = true;
    let birth;
    try { birth = form.read(); }
    catch (value) { showError(value, "입력한 정보를 확인해 주세요."); form.focus(value.field); return; }
    saving = true; form.setBusy(true); reload.disabled = true;
    const requestRevision = revision;
    try {
      const saved = await client.saveBirth(birth, { ownerId });
      if (requestRevision !== revision) return;
      if (!saved?.birth) throw new AuthApiError("저장 결과를 확인하지 못했어요. 저장된 정보를 다시 확인해 주세요.", "invalid_member_result");
      const storedBirth = readMemberBirth(saved.birth);
      hasBirth = true; form.fill(storedBirth); required.hidden = true; home.hidden = false;
      editorTitle.textContent = "사주 정보 수정";
      status.textContent = "사주 정보를 저장했어요. 만세력을 확인하고 있어요.";
      result.replaceChildren();
      const calculated = await client.getSaju({ ownerId });
      if (requestRevision !== revision) return;
      result.replaceChildren(renderMemberSaju(calculated, document));
      status.textContent = "사주 정보를 저장했어요. 아래에서 내 만세력을 확인해 보세요.";
    } catch (value) {
      if (requestRevision !== revision) return;
      if (value.code === "account_changed") clearPrivateData();
      else if (value.status === 401 && value.code !== "save_confirmation_required") expire();
      showError(value, hasBirth ? "저장된 정보와 만세력 상태를 다시 확인해 주세요." : "저장 상태를 확인하지 못했어요. 저장된 정보를 먼저 다시 확인해 주세요.");
    } finally { saving = false; form.setBusy(false); reload.disabled = false; }
  });
  login.addEventListener("click", () => onLogin());
  reload.addEventListener("click", async () => {
    try {
      const value = await client.session();
      onVerifiedSession(value);
      await updateSession(value);
    }
    catch (value) {
      if (value.status === 401) expire();
      showError(value, "로그인 상태를 확인하지 못했어요.");
    }
  });
  async function updateSession(value) {
    revision += 1; controller?.abort(); currentSession = value;
    clearPrivateData(); error.hidden = true; reload.hidden = !value.authenticated;
    guest.hidden = value.authenticated; home.hidden = value.authenticated;
    if (!value.authenticated) { status.textContent = "내 사주를 보려면 로그인해 주세요."; return; }
    ownerId = value.user.id;
    await load();
  }
  return { updateSession, reload: load, destroy() { revision += 1; controller?.abort(); clearPrivateData(); } };
}

function mountMemberPage() {
  const app = document.querySelector("#member-app");
  app.innerHTML = `<div class="site member-site"><header class="topbar">${brandMark({ size: "sm" })}
    <div class="topbar-actions"><img class="member-header-mascot" src="${MASCOT}" alt="" width="42" height="42" /><div data-auth-container></div></div></header>
    <p class="auth-feedback" data-auth-notice role="status" hidden></p><main class="member-main"></main></div>`;
  const client = createAuthClient();
  let auth;
  const page = createMemberPage({ container: app.querySelector("main"), client,
    onLogin: () => auth.open(), onSessionExpired: () => auth.expireSession(),
    onVerifiedSession: (value) => auth.confirmSession(value) });
  auth = createAuthUI({ container: app.querySelector("[data-auth-container]"), noticeElement: app.querySelector("[data-auth-notice]"), client,
    onSessionChange: (value) => { void page.updateSession(value); } });
}

if (typeof globalThis.document !== "undefined") {
  startFrontend(globalThis.location, mountMemberPage);
}
