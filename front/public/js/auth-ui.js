/** CR-032 / T-053: a provider chooser and confirmed, in-memory login status. */
import { AuthApiError, LOGIN_PROVIDERS, browserLoginUrl, consumeLoginOutcome } from "./auth-api.js";
import { createFrontendClient } from "./frontend-client.js";

function node(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(document, className, text) {
  const element = node(document, "button", className, text);
  element.type = "button";
  return element;
}

export function createAuthUI({ container, noticeElement, document = globalThis.document,
  location = globalThis.location, history = globalThis.history, client = createFrontendClient(),
  navigate = (url) => location.assign(url), onSessionChange = () => {}, loadOverviewOnEntry = false,
  onOverviewError = () => {},
  eventTarget = document.defaultView || globalThis.window,
  channelFactory = (name) => eventTarget?.BroadcastChannel ? new eventTarget.BroadcastChannel(name) : null } = {}) {
  const controls = node(document, "div", "auth-controls");
  const login = button(document, "auth-login-button", "로그인");
  login.setAttribute("aria-haspopup", "dialog");
  login.setAttribute("aria-controls", "auth-login-dialog");
  const account = node(document, "div", "auth-account");
  account.hidden = true;
  const nickname = node(document, "span", "auth-user-name");
  const memberLink = node(document, "a", "auth-member-link", "내 사주·만세력");
  memberLink.setAttribute("href", "/my-saju.html");
  const logout = button(document, "auth-logout-button", "로그아웃");
  account.append(nickname, memberLink, logout);
  controls.append(login, account);
  container.append(controls);
  const notice = noticeElement || node(document, "p", "auth-feedback");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  if (!noticeElement) document.body.append(notice);

  const dialog = node(document, "dialog", "auth-dialog");
  dialog.id = "auth-login-dialog";
  dialog.setAttribute("aria-labelledby", "auth-login-title");
  const heading = node(document, "div", "auth-dialog-heading");
  const title = node(document, "h2", "", "운아리 로그인");
  title.id = "auth-login-title";
  const close = button(document, "dialog-close", "×");
  close.setAttribute("aria-label", "로그인 화면 닫기");
  heading.append(title, close);
  const content = node(document, "div", "auth-dialog-content");
  const intro = node(document, "p", "auth-intro", client.isMock
    ? "화면 확인용 로그인이에요. 어떤 방법을 선택해도 샘플 회원으로 바로 시작해요."
    : "편한 방법으로 로그인해 주세요.");
  const status = node(document, "p", "auth-availability");
  status.setAttribute("role", "status");
  const list = node(document, "div", "auth-provider-list");
  const providerButtons = new Map();
  for (const provider of LOGIN_PROVIDERS) {
    const choice = button(document, `auth-provider auth-provider--${provider.provider}`);
    choice.setAttribute("data-provider", provider.provider);
    choice.disabled = true;
    const symbol = node(document, "span", "auth-provider-symbol", provider.symbol);
    symbol.setAttribute("aria-hidden", "true");
    const label = node(document, "span", "auth-provider-label", `${provider.name}로 로그인`);
    const availability = node(document, "small", "auth-provider-availability", "확인 중");
    choice.append(symbol, label, availability);
    list.append(choice);
    providerButtons.set(provider.provider, { choice, availability });
  }
  const errorBox = node(document, "p", "auth-error");
  errorBox.setAttribute("role", "alert");
  errorBox.hidden = true;
  const retry = button(document, "btn btn-ghost auth-retry", "다시 확인하기");
  const hint = node(document, "p", "auth-hint", "로그인하면 저장한 사주로 모든 운세를 이용할 수 있어요.");
  content.append(intro, status, list, errorBox, retry, hint);
  dialog.append(heading, content);
  document.body.append(dialog);

  let state = { authenticated: false, user: null, csrf_token: null };
  let providers = [];
  let providerController;
  let sessionController;
  let providerVersion = 0;
  let sessionVersion = 0;
  let sessionTask;
  let opener;
  let destroyed = false;
  let navigating = false;
  let logoutPending = false;
  let outcome = consumeLoginOutcome(location, history);
  let sessionChannel;

  function anonymousSession() {
    return { authenticated: false, user: null, csrf_token: null, refresh_available: false, requires_birth_registration: false };
  }

  function cancelSessionCheck() {
    sessionVersion += 1;
    sessionController?.abort();
    sessionController = undefined;
    sessionTask = undefined;
  }

  function publishSessionChange() {
    // The channel carries no account, session or birth information.
    try { sessionChannel?.postMessage("changed"); } catch { /* Lifecycle checks remain available. */ }
  }

  function announce(message) {
    notice.textContent = message;
    notice.hidden = !message;
  }

  function showError(error) {
    errorBox.textContent = error instanceof AuthApiError ? error.message : "로그인을 확인하지 못했어요. 잠시 후 다시 확인해 주세요.";
    errorBox.hidden = false;
  }

  function applySession(value, notify = true, overview) {
    state = value;
    login.hidden = state.authenticated;
    account.hidden = !state.authenticated;
    nickname.textContent = state.authenticated ? `${state.user.nickname}님` : "";
    if (state.authenticated && dialog.open && (!client.isMock || navigating)) dialog.close();
    if (notify) onSessionChange(state, overview);
  }

  async function refreshSession({ notifyUnchanged = true, includeOverview = false } = {}) {
    if (sessionTask) {
      if (!includeOverview || sessionTask.includesOverview) return sessionTask.promise;
      cancelSessionCheck();
    }
    const revision = ++sessionVersion;
    const controller = new AbortController();
    sessionController = controller;
    const work = async () => {
      try {
        const options = { signal: controller.signal };
        const overview = includeOverview ? await client.memberOverview(options) : undefined;
        const value = includeOverview ? overview.session : await client.session(options);
        if (destroyed || revision !== sessionVersion) return;
        const sameMember = state.authenticated === value.authenticated
          && (!value.authenticated || state.user.id === value.user.id)
          && state.requires_birth_registration === value.requires_birth_registration;
        applySession(value, notifyUnchanged || !sameMember, overview);
        if (outcome === "success") {
          announce(value.authenticated ? "로그인했어요. 반가워요." : "로그인을 확인하지 못했어요. 다시 로그인해 주세요.");
          if (value.authenticated) publishSessionChange();
          outcome = null;
        }
      } catch (error) {
        if (destroyed || revision !== sessionVersion || error.name === "AbortError") return;
        applySession(anonymousSession());
        if (includeOverview) onOverviewError(error);
        else announce("로그인 상태를 확인하지 못했어요. 로그인 버튼에서 다시 확인해 주세요.");
      } finally {
        if (revision === sessionVersion) {
          sessionTask = undefined;
          sessionController = undefined;
        }
      }
    };
    sessionTask = { promise: Promise.resolve().then(work), includesOverview: includeOverview };
    return sessionTask.promise;
  }

  function revalidateSession() {
    if (destroyed || logoutPending) return;
    return refreshSession({ notifyUnchanged: false });
  }

  function revalidateVisibleSession() {
    if (document.visibilityState !== "hidden") return revalidateSession();
  }

  function revalidatePageShow(event) {
    if (!loadOverviewOnEntry || event?.persisted === true) return revalidateSession();
  }

  function receiveSessionChange(event) {
    if (destroyed || event.data !== "changed") return;
    cancelSessionCheck();
    // A changed cookie makes the old page's private views unsafe until verified.
    applySession(anonymousSession());
    return revalidateSession();
  }

  async function loadProviders() {
    const revision = ++providerVersion;
    providerController?.abort();
    const controller = new AbortController();
    providerController = controller;
    errorBox.hidden = true;
    errorBox.textContent = "";
    retry.disabled = true;
    status.textContent = "사용할 수 있는 로그인 방법을 확인하고 있어요.";
    for (const { choice, availability } of providerButtons.values()) {
      choice.disabled = true;
      availability.textContent = "확인 중";
    }
    try {
      const items = await client.providers({ signal: controller.signal });
      if (destroyed || revision !== providerVersion || !dialog.open) return;
      providers = items;
      for (const provider of items) {
        const { choice, availability } = providerButtons.get(provider.provider);
        choice.disabled = !provider.configured;
        availability.textContent = provider.configured ? "" : "준비 중";
      }
      status.textContent = items.some((provider) => provider.configured)
        ? "원하는 로그인 방법을 선택해 주세요." : "로그인을 준비하고 있어요. 준비가 완료되면 운세를 이용할 수 있어요.";
    } catch (error) {
      if (destroyed || revision !== providerVersion || error.name === "AbortError") return;
      status.textContent = "로그인 방법을 준비하고 있어요. 준비가 완료되면 운세를 이용할 수 있어요.";
      for (const { availability } of providerButtons.values()) availability.textContent = "확인 필요";
      showError(error);
    } finally {
      if (revision === providerVersion) {
        providerController = undefined;
        retry.disabled = false;
      }
    }
  }

  async function open(trigger = login) {
    if (destroyed || dialog.open || (state.authenticated && !client.isMock)) return;
    opener = trigger;
    navigating = false;
    dialog.showModal();
    return Promise.allSettled([loadProviders(), ...(client.isMock ? [] : [refreshSession()])]);
  }

  login.addEventListener("click", () => open(login));
  close.addEventListener("click", () => dialog.close());
  retry.addEventListener("click", () => Promise.allSettled([loadProviders(), refreshSession()]));
  dialog.addEventListener("close", () => {
    providerVersion += 1;
    providerController?.abort();
    providerController = undefined;
    navigating = false;
    (state.authenticated ? logout : opener)?.focus();
  });
  for (const provider of LOGIN_PROVIDERS) {
    providerButtons.get(provider.provider).choice.addEventListener("click", async () => {
      const selected = providers.find((item) => item.provider === provider.provider);
      if (!selected?.configured || navigating) return;
      try {
        if (client.isMock) {
          navigating = true;
          for (const { choice } of providerButtons.values()) choice.disabled = true;
          status.textContent = "샘플 회원으로 시작하고 있어요.";
          await client.login(selected.provider);
          cancelSessionCheck();
          await refreshSession({ includeOverview: loadOverviewOnEntry });
          if (!destroyed) announce("샘플 회원으로 로그인했어요.");
          return;
        }
        const url = browserLoginUrl(selected.provider, selected.login_path, location.origin);
        navigating = true;
        for (const { choice } of providerButtons.values()) choice.disabled = true;
        retry.disabled = true;
        status.textContent = `${provider.name} 로그인 화면으로 이동하고 있어요.`;
        navigate(url);
      } catch (error) {
        navigating = false;
        for (const item of providers) providerButtons.get(item.provider).choice.disabled = !item.configured;
        retry.disabled = false;
        showError(error);
      }
    });
  }
  logout.addEventListener("click", async () => {
    if (!state.authenticated || logoutPending) return;
    logoutPending = true;
    logout.disabled = true;
    cancelSessionCheck();
    try {
      await client.logout(state.csrf_token);
      if (destroyed) return;
      applySession(anonymousSession());
      publishSessionChange();
      announce("로그아웃했어요.");
    } catch (error) {
      if (destroyed) return;
      if (error.code === "auth_expired" || error.status === 401) applySession(anonymousSession());
      announce(error instanceof AuthApiError ? error.message : "로그아웃을 확인하지 못했어요. 다시 시도해 주세요.");
    } finally {
      logoutPending = false;
      logout.disabled = false;
    }
  });

  if (outcome === "cancelled" || outcome === "error") {
    announce(outcome === "cancelled" ? "로그인을 취소했어요. 운세를 보려면 다시 로그인해 주세요."
      : "로그인을 마치지 못했어요. 다시 시도해 주세요.");
    outcome = null;
  }
  eventTarget?.addEventListener("focus", revalidateSession);
  eventTarget?.addEventListener("pageshow", revalidatePageShow);
  document.addEventListener?.("visibilitychange", revalidateVisibleSession);
  try {
    sessionChannel = client.isMock ? null : channelFactory("woonari-session-changes");
    sessionChannel?.addEventListener("message", receiveSessionChange);
  } catch {
    sessionChannel?.close();
    sessionChannel = undefined;
  }
  const ready = refreshSession({ includeOverview: loadOverviewOnEntry });
  return {
    ready, open,
    reloadOverview() {
      if (!destroyed && !logoutPending) return refreshSession({ includeOverview: true });
    },
    confirmSession(value) {
      if (destroyed) return;
      cancelSessionCheck();
      applySession(value, false);
    },
    expireSession() {
      if (destroyed) return;
      cancelSessionCheck();
      applySession(anonymousSession());
      announce("로그인 시간이 지났어요. 다시 로그인해 주세요.");
    },
    destroy() {
      destroyed = true;
      providerVersion += 1;
      cancelSessionCheck();
      providerController?.abort();
      eventTarget?.removeEventListener("focus", revalidateSession);
      eventTarget?.removeEventListener("pageshow", revalidatePageShow);
      document.removeEventListener?.("visibilitychange", revalidateVisibleSession);
      sessionChannel?.removeEventListener("message", receiveSessionChange);
      sessionChannel?.close();
      if (dialog.open) dialog.close();
      dialog.remove();
      controls.remove();
      if (!noticeElement) notice.remove();
    },
  };
}
