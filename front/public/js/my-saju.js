/** CR-038 / T-063: owner-scoped saju profiles, summaries and Manse graphics. */
import { brandMark } from "./brand.js";
import { AuthApiError, createAuthClient, startFrontend } from "./auth-api.js";
import { createAuthUI } from "./auth-ui.js";
import { createMemberBirthForm, readMemberBirth, readRelatedProfile } from "./member-form.js";
const MASCOT = new URL("../images/mascot.png", import.meta.url).href;
const STEM_READINGS = new Map([
  ["甲", "갑"], ["乙", "을"], ["丙", "병"], ["丁", "정"], ["戊", "무"],
  ["己", "기"], ["庚", "경"], ["辛", "신"], ["壬", "임"], ["癸", "계"],
]);
const ELEMENT_STYLE = [
  { key: "목", hanja: "木", label: "나무", color: "#648f73" },
  { key: "화", hanja: "火", label: "불", color: "#d98170" },
  { key: "토", hanja: "土", label: "흙", color: "#c9a05a" },
  { key: "금", hanja: "金", label: "금속", color: "#929da6" },
  { key: "수", hanja: "水", label: "물", color: "#6d9db8" },
];

function node(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function combinedNotation(hanja, hangul) {
  const first = typeof hanja === "string" ? hanja.trim() : "";
  const second = typeof hangul === "string" ? hangul.trim() : "";
  return first && second ? `${first}(${second})` : first || second || "—";
}

function elementGraphic(counts, document) {
  const total = ELEMENT_STYLE.reduce((sum, { key }) => sum + counts[key], 0);
  if (!Number.isSafeInteger(total)) throw new AuthApiError("오행 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  const chart = node(document, "figure", "member-elements-chart");
  const donut = node(document, "div", "member-elements-donut");
  donut.setAttribute("role", "img");
  const legend = node(document, "ul", "member-elements-legend");
  const descriptions = [];
  const segments = [];
  let cursor = 0;
  for (const { key, hanja, label, color } of ELEMENT_STYLE) {
    const value = counts[key];
    const percentage = total ? value / total * 100 : 0;
    const rounded = Math.round(percentage * 100) / 100;
    const percentText = percentage > 0 && rounded === 0 ? "0.01% 미만" : `${rounded}%`;
    const description = `${hanja} · ${label} ${value}개 (${percentText})`;
    descriptions.push(description);
    if (value > 0) {
      const start = cursor / total * 100;
      cursor += value;
      segments.push(`${color} ${start}% ${cursor / total * 100}%`);
    }
    const item = node(document, "li", "member-element-row");
    item.setAttribute("data-element", key);
    item.setAttribute("title", description);
    item.setAttribute("style", `--element-color: ${color};`);
    item.append(node(document, "span", "member-element-label", `${hanja} · ${label}`),
      node(document, "span", "visually-hidden", `${value}개, ${percentText}`));
    const track = node(document, "div", "member-element-track");
    track.setAttribute("aria-hidden", "true");
    const fill = node(document, "span", "member-element-fill");
    fill.setAttribute("style", `width: ${percentage}%;`);
    track.append(fill);
    item.append(track);
    if (value === 0) item.append(node(document, "span", "member-element-empty", "포함 없음"));
    legend.append(item);
  }
  const ring = total ? `conic-gradient(${segments.join(", ")})` : "#e8e2dd";
  donut.setAttribute("style", `--element-ring: ${ring};`);
  donut.setAttribute("aria-label", `오행의 기운: ${total ? "" : "표시할 기운이 없어요. "}${descriptions.join(", ")}`);
  const center = node(document, "span", "member-elements-center", "오행 분포");
  center.setAttribute("aria-hidden", "true");
  donut.append(center);
  chart.append(donut, legend);
  if (!total) chart.append(node(document, "figcaption", "member-elements-empty", "표시할 기운이 없어요."));
  return chart;
}

export function renderMemberSaju(saju, document = globalThis.document, { title = "내 만세력" } = {}) {
  const columns = [["year", "태어난 해"], ["month", "태어난 달"], ["day", "태어난 날"], ["hour", "태어난 시각"]];
  if (!saju || typeof saju.solar_birth !== "string" || !saju.solar_birth.trim() || !saju.lunar_birth
    || ["year", "month", "day"].some((key) => !Number.isInteger(saju.lunar_birth[key]))
    || typeof saju.lunar_birth.leap_month !== "boolean"
    || columns.some(([key]) => typeof saju.pillars?.[key]?.hangul !== "string" || !saju.pillars[key].hangul.trim()
      || typeof saju.pillars[key].hanja !== "string" || !saju.pillars[key].hanja.trim())
    || ELEMENT_STYLE.some(({ key }) => !Number.isSafeInteger(saju.elements?.[key]) || saju.elements[key] < 0)) {
    throw new AuthApiError("만세력 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  }
  if (!Number.isSafeInteger(ELEMENT_STYLE.reduce((sum, { key }) => sum + saju.elements[key], 0))) {
    throw new AuthApiError("오행 결과를 확인할 수 없어요. 다시 확인해 주세요.", "invalid_member_result");
  }
  const card = node(document, "section", "member-manse-card");
  card.append(node(document, "h2", "", title));
  const solar = saju.solar_birth.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  card.append(node(document, "p", "member-converted-date", solar
    ? `양력 ${solar[1]}년 ${Number(solar[2])}월 ${Number(solar[3])}일 ${solar[4]}:${solar[5]} · 한국시간`
    : `양력 ${saju.solar_birth}`));
  const lunar = saju.lunar_birth;
  card.append(node(document, "p", "member-converted-date", `음력 ${lunar.year}년 ${lunar.month}월 ${lunar.day}일 · ${lunar.leap_month ? "윤달" : "일반 달"}`));
  const pillars = node(document, "dl", "pillar-grid member-pillars");
  for (const [key, title] of columns) {
    const item = node(document, "div");
    item.append(node(document, "dt", "", title), node(document, "dd", "member-pillar-value",
      combinedNotation(saju.pillars[key].hanja, saju.pillars[key].hangul)));
    pillars.append(item);
  }
  const master = typeof saju.day_master === "string" ? saju.day_master.trim() : "";
  card.append(pillars, node(document, "p", "member-day-master", `일간 ${combinedNotation(master, STEM_READINGS.get(master))}`),
    node(document, "h3", "member-small-title", "오행의 기운"), elementGraphic(saju.elements, document));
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
  const profilesSection = node(document, "section", "member-profiles"); profilesSection.hidden = true;
  const profilesHeading = node(document, "div", "member-section-heading");
  const add = node(document, "button", "btn member-profile-add", "+ 프로필 추가"); add.type = "button";
  profilesHeading.append(node(document, "h2", "", "함께 보는 사주"), add);
  const profileList = node(document, "div", "member-profile-list");
  profileList.setAttribute("role", "group"); profileList.setAttribute("aria-label", "만세력을 볼 사람 선택");
  const listError = node(document, "p", "member-list-error"); listError.hidden = true; listError.setAttribute("role", "status");
  const listRetry = node(document, "button", "btn btn-ghost member-profiles-retry", "프로필 목록 다시 확인"); listRetry.type = "button"; listRetry.hidden = true;
  profilesSection.append(profilesHeading, profileList, listError, listRetry);
  const summary = node(document, "section", "member-profile-summary"); summary.hidden = true;
  const summaryHeader = node(document, "div", "member-summary-header");
  const summaryName = node(document, "h2", "member-summary-name");
  summaryName.setAttribute("tabindex", "-1");
  const edit = node(document, "button", "btn member-profile-edit", "수정"); edit.type = "button";
  summaryHeader.append(summaryName, edit);
  const summaryDetails = node(document, "dl", "member-summary-details");
  summary.append(node(document, "p", "member-summary-eyebrow", "저장된 사주 정보"), summaryHeader, summaryDetails,
    node(document, "p", "member-summary-note", "한국시간 기준 · 수정한 정보는 선택한 프로필에만 저장돼요."));
  const editor = node(document, "section", "member-editor"); editor.hidden = true;
  const editorTitle = node(document, "h2", "", "사주 정보 등록");
  const required = node(document, "p", "member-required", "로그인한 계정의 사주 정보를 먼저 등록해 주세요.");
  const form = createMemberBirthForm(document, { includeProfileFields: true });
  const cancel = node(document, "button", "btn btn-ghost member-edit-cancel", "취소"); cancel.type = "button";
  editor.append(editorTitle, required, form.element, cancel,
    node(document, "p", "privacy-note", "내 계정에 저장하는 정보예요. 브라우저 저장소에는 보관하지 않아요."));
  const result = node(document, "div", "member-manse");
  const chartError = node(document, "p", "member-manse-error"); chartError.hidden = true; chartError.setAttribute("role", "status");
  const chartRetry = node(document, "button", "btn btn-ghost member-manse-retry", "만세력 다시 확인"); chartRetry.type = "button"; chartRetry.hidden = true;
  const reload = node(document, "button", "btn btn-ghost member-reload", "저장된 정보 다시 확인"); reload.type = "button"; reload.hidden = true;
  const home = node(document, "a", "member-home-link", "운세 화면으로"); home.setAttribute("href", "/"); home.hidden = true;
  container.append(title, status, error, guest, profilesSection, summary, editor, result, chartError, chartRetry, reload, home);
  let currentSession;
  let ownerId;
  let selfBirth = null;
  let profiles = [];
  let selectedId = "self";
  let editMode = null;
  let epoch = 0;
  let viewRevision = 0;
  let listRevision = 0;
  let viewController;
  let listController;
  let saveToken = null;
  let loading = false;
  let listLoading = false;

  const profileName = (record) => record ? `${record.relation_text}${record.alias ? ` · ${record.alias}` : ""}` : "본인";
  const selectedRecord = () => profiles.find((record) => record.id === selectedId);
  const selectedBirth = () => selectedId === "self" ? selfBirth : selectedRecord()?.birth;
  const validView = (requestEpoch, revision) => requestEpoch === epoch && revision === viewRevision && !!currentSession?.authenticated;
  function validatedRecord(value) {
    if (!value || typeof value.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
      || !(value.alias === null || typeof value.alias === "string")) {
      throw new AuthApiError("프로필 정보를 확인하지 못했어요. 목록을 다시 확인해 주세요.", "invalid_member_result");
    }
    return { ...value, ...readRelatedProfile({ ...value.birth, relation_text: value.relation_text, alias: value.alias }) };
  }
  function upsert(record) {
    profiles = profiles.some(({ id }) => id === record.id)
      ? profiles.map((item) => item.id === record.id ? record : item) : [...profiles, record];
  }
  function syncBusy() {
    const busy = !!saveToken;
    form.setBusy(busy); add.disabled = busy || !selfBirth; edit.disabled = busy || loading;
    cancel.disabled = busy; reload.disabled = busy || loading; listRetry.disabled = busy || listLoading;
    chartRetry.disabled = busy || loading;
    for (const choice of profileList.children) choice.disabled = busy;
  }
  function renderChoices(focusId) {
    profileList.replaceChildren();
    for (const [id, name, subtitle] of [["self", "본인", "내 사주"], ...profiles.map((record) => [record.id, profileName(record), "가족·지인"])]) {
      const choice = node(document, "button", `member-profile-choice${selectedId === id ? " is-selected" : ""}`);
      choice.type = "button"; choice.setAttribute("data-profile-id", id); choice.setAttribute("aria-pressed", String(selectedId === id));
      choice.append(node(document, "span", "member-choice-caption", subtitle), node(document, "span", "member-choice-name", name));
      choice.addEventListener("click", () => { if (!saveToken) void selectProfile(id, true); });
      profileList.append(choice);
      if (id === focusId) choice.focus();
    }
    syncBusy();
  }
  function renderSummary() {
    const birth = selectedBirth();
    summaryDetails.replaceChildren(); summaryName.textContent = selectedId === "self" ? "본인" : profileName(selectedRecord());
    if (!birth) { summary.hidden = true; return; }
    for (const [label, value] of [
      ["생년월일", `${birth.year}년 ${birth.month}월 ${birth.day}일`],
      ["태어난 시각", `${String(birth.hour).padStart(2, "0")}:${String(birth.minute).padStart(2, "0")}`],
      ["생일 달력", birth.calendar === "solar" ? "양력" : `음력 · ${birth.leap_month ? "윤달" : "일반 달"}`],
      ["성별", birth.gender === "male" ? "남성" : "여성"],
    ]) {
      const item = node(document, "div"); item.append(node(document, "dt", "", label), node(document, "dd", "", value)); summaryDetails.append(item);
    }
    summary.hidden = !!editMode;
  }
  function clearEditor() {
    editMode = null; form.fillProfile(null); form.setProfileMode(false); editorTitle.textContent = "사주 정보 등록"; editor.hidden = true;
  }
  function invalidateView() { viewRevision += 1; viewController?.abort(); loading = false; }
  function showError(value, fallback) {
    error.textContent = value instanceof AuthApiError || value?.name === "MemberBirthError" ? value.message : fallback;
    error.hidden = false; error.focus();
  }
  function clearPrivateData() {
    invalidateView(); listRevision += 1; listController?.abort(); saveToken = null; listLoading = false;
    clearEditor(); result.replaceChildren(); result.hidden = false; summaryDetails.replaceChildren(); summaryName.textContent = "";
    summary.hidden = true; profileList.replaceChildren(); profilesSection.hidden = true;
    chartError.textContent = ""; chartError.hidden = true; chartRetry.hidden = true;
    listError.textContent = ""; listError.hidden = true; listRetry.hidden = true;
    error.textContent = ""; error.hidden = true;
    home.hidden = true; selfBirth = null; profiles = []; selectedId = "self"; ownerId = undefined; syncBusy();
  }
  function expire() {
    epoch += 1; currentSession = undefined; clearPrivateData(); guest.hidden = false; home.hidden = false; reload.hidden = true;
    status.textContent = "로그인 상태를 다시 확인해 주세요."; onSessionExpired();
  }
  function sessionFailure(value) {
    if (value?.status === 401 && value.code !== "save_confirmation_required") { expire(); return true; }
    if (value?.code === "account_changed") {
      epoch += 1; clearPrivateData(); status.textContent = "로그인한 회원이 바뀌었어요. 저장된 정보를 다시 확인해 주세요.";
      reload.hidden = false; return true;
    }
    return false;
  }
  function openEditor(mode, record) {
    if (saveToken) return;
    invalidateView(); editMode = mode; error.hidden = true;
    const related = mode.type === "add" || mode.type === "edit-profile";
    form.setProfileMode(related);
    if (related) form.fillProfile(record || null); else form.fill(selfBirth);
    required.hidden = mode.type !== "required-self"; cancel.hidden = mode.type === "required-self";
    editorTitle.textContent = mode.type === "add" ? "새 프로필 추가" : mode.type === "required-self" ? "내 사주 정보 등록" : `${related ? profileName(record) : "본인"} 사주 정보 수정`;
    editor.hidden = false; summary.hidden = true; result.hidden = true; chartError.hidden = true; chartRetry.hidden = true;
    status.textContent = mode.type === "add" ? "관계·호칭과 사주 정보를 입력해 주세요." : "선택한 프로필의 정보를 확인해 주세요.";
    syncBusy(); form.focus(related ? "relation_text" : "year");
  }
  async function loadProfiles() {
    if (!currentSession?.authenticated || !selfBirth) return;
    const requestEpoch = epoch; const revision = ++listRevision; const requestOwner = ownerId;
    listController?.abort(); listController = new AbortController(); listLoading = true;
    listError.hidden = true; listRetry.hidden = true; syncBusy();
    try {
      const response = await client.listProfiles({ signal: listController.signal, ownerId: requestOwner });
      if (requestEpoch !== epoch || revision !== listRevision) return;
      if (!Array.isArray(response?.items)) throw new AuthApiError("프로필 목록을 확인하지 못했어요.", "invalid_member_result");
      const incoming = response.items.map(validatedRecord);
      if (new Set(incoming.map(({ id }) => id)).size !== incoming.length) throw new AuthApiError("프로필 목록을 확인하지 못했어요.", "invalid_member_result");
      // A background list must not replace the selected record's fresher detail/save response.
      const selected = selectedRecord(); profiles = incoming.map((record) => selected?.id === record.id ? selected : record);
      if (selected && !profiles.some(({ id }) => id === selected.id)) upsert(selected);
      renderChoices(); if (!editMode) renderSummary();
    } catch (value) {
      if (requestEpoch !== epoch || revision !== listRevision || value?.name === "AbortError") return;
      if (sessionFailure(value)) return;
      listError.textContent = "가족·지인 목록을 불러오지 못했어요. 본인 사주는 계속 확인할 수 있어요.";
      listError.hidden = false; listRetry.hidden = false;
    } finally { if (requestEpoch === epoch && revision === listRevision) { listLoading = false; syncBusy(); } }
  }
  async function loadChart(requestEpoch, revision, signal) {
    if (!selectedBirth()) return;
    const id = selectedId; const requestOwner = ownerId;
    chartError.hidden = true; chartRetry.hidden = true; loading = true; syncBusy();
    try {
      const calculated = id === "self" ? await client.getSaju({ signal, ownerId: requestOwner })
        : await client.getProfileSaju(id, { signal, ownerId: requestOwner });
      if (!validView(requestEpoch, revision) || id !== selectedId || editMode) return;
      result.replaceChildren(renderMemberSaju(calculated, document, { title: id === "self" ? "내 만세력" : `${profileName(selectedRecord())}의 만세력` }));
      result.hidden = false; status.textContent = "저장된 정보와 선택한 사람의 만세력을 확인해 보세요.";
    } catch (value) {
      if (!validView(requestEpoch, revision) || value?.name === "AbortError") return;
      if (sessionFailure(value)) return;
      chartError.textContent = "사주 정보는 저장되어 있어요. 만세력을 불러오지 못해 다시 확인이 필요해요.";
      chartError.hidden = false; chartRetry.hidden = false; status.textContent = "저장된 사주 정보를 확인할 수 있어요.";
    } finally { if (validView(requestEpoch, revision)) { loading = false; syncBusy(); } }
  }
  async function selectProfile(id, focus = false, { read = true } = {}) {
    if (saveToken || !currentSession?.authenticated || !selfBirth || id !== "self" && !profiles.some((record) => record.id === id)) return;
    invalidateView(); const revision = viewRevision; const requestEpoch = epoch; const requestOwner = ownerId;
    viewController = new AbortController(); const signal = viewController.signal;
    selectedId = id; clearEditor(); error.hidden = true; result.replaceChildren(); result.hidden = false;
    chartError.hidden = true; chartRetry.hidden = true; renderChoices(focus ? id : undefined); renderSummary();
    status.textContent = "선택한 사람의 만세력을 확인하고 있어요."; loading = true; syncBusy();
    try {
      if (read) {
        const response = id === "self" ? await client.getBirth({ signal, ownerId: requestOwner })
          : await client.getProfile(id, { signal, ownerId: requestOwner });
        if (!validView(requestEpoch, revision)) return;
        if (id === "self") {
          if (!response?.birth) { selfBirth = null; profiles = []; profileList.replaceChildren(); profilesSection.hidden = true; home.hidden = true; openEditor({ type: "required-self", target: "self" }); return; }
          selfBirth = readMemberBirth(response.birth);
        } else {
          const record = validatedRecord(response);
          if (record.id !== id) throw new AuthApiError("선택한 프로필을 다시 확인해 주세요.", "invalid_member_result");
          upsert(record);
        }
        renderChoices(focus ? id : undefined); renderSummary();
      }
      await loadChart(requestEpoch, revision, signal);
    } catch (value) {
      if (!validView(requestEpoch, revision) || value?.name === "AbortError") return;
      if (!sessionFailure(value)) { showError(value, "선택한 정보를 불러오지 못했어요. 저장된 정보를 다시 확인해 주세요."); chartRetry.hidden = false; }
    } finally { if (validView(requestEpoch, revision)) { loading = false; syncBusy(); } }
  }
  async function load() {
    if (saveToken || !currentSession?.authenticated || !ownerId) return;
    invalidateView(); const revision = viewRevision; const requestEpoch = epoch; const requestOwner = ownerId;
    viewController = new AbortController(); const signal = viewController.signal;
    clearEditor(); error.hidden = true; result.replaceChildren(); summary.hidden = true;
    chartError.hidden = true; chartRetry.hidden = true; reload.hidden = false; loading = true; syncBusy();
    status.textContent = "저장된 정보를 확인하고 있어요.";
    try {
      const response = await client.getBirth({ signal, ownerId: requestOwner });
      if (!validView(requestEpoch, revision)) return;
      if (!response || !(response.birth === null || response.birth && typeof response.birth === "object" && !Array.isArray(response.birth))) {
        throw new AuthApiError("저장된 정보를 확인하지 못했어요.", "invalid_member_result");
      }
      selfBirth = response.birth === null ? null : readMemberBirth(response.birth); selectedId = "self";
      if (!selfBirth) {
        profiles = []; profileList.replaceChildren(); profilesSection.hidden = true; home.hidden = true;
        openEditor({ type: "required-self", target: "self" });
        status.textContent = "내 사주 정보를 먼저 등록하면 가족·지인의 사주도 추가할 수 있어요."; return;
      }
      profilesSection.hidden = false; home.hidden = false; renderChoices(); renderSummary();
      await Promise.all([loadProfiles(), loadChart(requestEpoch, revision, signal)]);
    } catch (value) {
      if (!validView(requestEpoch, revision) || value?.name === "AbortError") return;
      if (!sessionFailure(value)) showError(value, "저장된 정보를 확인하지 못했어요. 다시 확인해 주세요.");
    } finally { if (validView(requestEpoch, revision)) { loading = false; syncBusy(); } }
  }
  form.element.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saveToken || !editMode || !currentSession?.authenticated || !ownerId) return;
    error.hidden = true;
    const mode = { ...editMode }; const related = mode.type === "add" || mode.type === "edit-profile";
    let payload;
    try { payload = related ? form.readProfile() : form.read(); }
    catch (value) { showError(value, "입력한 정보를 확인해 주세요."); form.focus(value.field); return; }
    invalidateView(); const token = {}; saveToken = token; const requestEpoch = epoch; const requestOwner = ownerId;
    syncBusy(); status.textContent = "선택한 프로필에 저장하고 있어요.";
    try {
      const saved = !related ? await client.saveBirth(payload, { ownerId: requestOwner })
        : mode.type === "add" ? await client.createProfile(payload, { ownerId: requestOwner })
          : await client.updateProfile(mode.target, payload, { ownerId: requestOwner });
      if (requestEpoch !== epoch || saveToken !== token) return;
      if (related) {
        const record = validatedRecord(saved);
        if (mode.type === "edit-profile" && record.id !== mode.target) throw new AuthApiError("저장된 프로필을 다시 확인해 주세요.", "invalid_member_result");
        upsert(record); selectedId = record.id;
      } else {
        if (!saved?.birth) throw new AuthApiError("저장 결과를 확인하지 못했어요. 저장된 정보를 다시 확인해 주세요.", "invalid_member_result");
        selfBirth = readMemberBirth(saved.birth); selectedId = "self";
      }
      clearEditor(); profilesSection.hidden = false; home.hidden = false; result.replaceChildren(); result.hidden = false;
      renderChoices(); renderSummary(); summaryName.focus(); status.textContent = "사주 정보를 저장했어요. 만세력을 확인하고 있어요.";
      const revision = viewRevision;
      await Promise.all([loadProfiles(), loadChart(requestEpoch, revision)]);
    } catch (value) {
      if (requestEpoch !== epoch || saveToken !== token) return;
      if (!sessionFailure(value)) showError(value, "저장 상태를 확인하지 못했어요. 저장된 정보를 먼저 다시 확인해 주세요.");
    } finally { if (requestEpoch === epoch && saveToken === token) { saveToken = null; syncBusy(); } }
  });
  add.addEventListener("click", () => { if (selfBirth && !saveToken) openEditor({ type: "add" }); });
  edit.addEventListener("click", () => {
    if (!saveToken && !loading && selectedBirth()) openEditor({ type: selectedId === "self" ? "edit-self" : "edit-profile", target: selectedId }, selectedRecord());
  });
  cancel.addEventListener("click", () => {
    if (saveToken || editMode?.type === "required-self") return;
    clearEditor(); error.hidden = true; renderSummary(); result.hidden = false;
    status.textContent = "저장된 사주 정보를 표시하고 있어요.";
    if (!result.children.length) void selectProfile(selectedId, false, { read: false }); else edit.focus();
  });
  listRetry.addEventListener("click", () => { if (!saveToken && !listLoading) void loadProfiles(); });
  chartRetry.addEventListener("click", () => { if (!saveToken && !loading) void selectProfile(selectedId); });
  login.addEventListener("click", () => onLogin());
  reload.addEventListener("click", async () => {
    if (saveToken || loading) return;
    const requestEpoch = epoch;
    try {
      const value = await client.session();
      if (requestEpoch !== epoch) return;
      onVerifiedSession(value); await updateSession(value);
    } catch (value) {
      if (requestEpoch !== epoch || sessionFailure(value)) return;
      showError(value, "로그인 상태를 확인하지 못했어요.");
    }
  });
  async function updateSession(value) {
    epoch += 1; currentSession = value;
    clearPrivateData(); error.hidden = true; reload.hidden = !value.authenticated;
    guest.hidden = value.authenticated; home.hidden = value.authenticated;
    if (!value.authenticated) { status.textContent = "내 사주를 보려면 로그인해 주세요."; return; }
    ownerId = value.user.id; await load();
  }
  return { updateSession, reload: load, destroy() { epoch += 1; currentSession = undefined; clearPrivateData(); } };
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
