/** CR-050 / T-084: member-first mobile journey with local mock purchases. */
import { brandMark } from './brand.js';
import { SERVICES, SERVICE_GROUPS, findService, serviceOptions } from './services.js';
import { createJourneyStore, SINGLE_READING_PRICE, ARI_PACKAGES, CHAT_REPLY_COST, journeyServicePeriod } from './journey-store.js';
import { createJourneyBirthForm } from './journey-birth.js';
import { renderFortuneResult } from './fortune-result.js';
import MASCOT from '../images/mascot.png';
import '../css/journey.css';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money = (value) => Number(value || 0).toLocaleString('ko-KR');
const dateText = (birth) => birth ? birth.year + '.' + String(birth.month).padStart(2, '0') + '.' + String(birth.day).padStart(2, '0') : '';
const timeText = (birth) => birth?.time_unknown ? '태어난 시간 모름' : String(birth?.hour ?? 0).padStart(2, '0') + ':' + String(birth?.minute ?? 0).padStart(2, '0');
const birthText = (birth) => dateText(birth) + ' · ' + (birth?.calendar === 'lunar' ? '음력' : '양력') + ' · ' + timeText(birth);
const ICONS = {daily:'☀',yearly:'✦',lifetime:'☾',wealth:'◈',studentluck:'✎',meetluck:'♡',sweetluck:'♥',love:'✉',ddiluck:'♧',ourgrowthluck:'❀',humanorganizationmanagement:'⌘',flowerluck:'✿',jewelryluck:'◇',preluck:'✧',biorhythm:'∿'};
const TOPICS = {"daily": ["오늘의 흐름", "일과 배움", "돈과 소비", "사람과 마음"], "yearly": ["한 해의 큰 흐름", "일과 목표", "돈과 생활", "사랑과 관계", "몸과 마음", "변화를 앞두고", "올해의 작은 실천"], "lifetime": ["나의 길을 알아가기", "오래 이어갈 관계", "생활의 바탕"], "wealth": ["돈이 머무는 습관", "소비를 결정할 때", "앞으로의 준비"], "studentluck": ["집중을 시작하는 방법", "공부의 리듬", "함께 배우는 시간"], "meetluck": ["첫 대화를 열 때", "서로를 알아가는 속도", "만남 뒤의 한마디"], "sweetluck": ["내가 편안한 사랑", "다름을 만났을 때", "오래 나눌 마음"], "love": ["지금 내 마음", "마음을 전하는 말", "나를 돌보는 시간"], "ddiluck": ["비슷해서 편한 사이", "달라서 배우는 사이", "관계를 이어가는 기준"], "ourgrowthluck": ["서로에게 힘이 되는 장면", "다른 속도를 맞추기", "함께 만드는 작은 목표"], "humanorganizationmanagement": ["대화의 시작", "함께 일할 때", "나의 경계 지키기"], "flowerluck": ["나를 닮은 꽃 이야기", "일상에서 피어나는 모습", "오늘의 작은 선물"], "jewelryluck": ["빛에 담긴 이야기", "내가 지키고 싶은 가치", "빛나는 일상 만들기"], "preluck": ["상상 속의 한 장면", "이야기에서 찾는 나", "오늘로 이어지는 선택"], "biorhythm": ["몸의 리듬", "마음의 리듬", "생각의 리듬"]};
const thumbnail = (className = '', alt = '') => '<img class="' + className + '" src="' + MASCOT + '" alt="' + alt + '" width="804" height="804">';
const arrow = '<span aria-hidden="true">↗</span>';
const price = money(SINGLE_READING_PRICE);

export function mountJourney({ container, store = createJourneyStore(), initialScreen = '', document = globalThis.document, location = globalThis.location, history = globalThis.history, eventTarget = globalThis.window } = {}) {
  for (const link of document.querySelectorAll('[data-member-font]')) {
    if (link.sheet) link.media = 'all';
    else link.addEventListener('load', () => { link.media = 'all'; }, { once:true });
  }
  let category = 'all';
  let birthForm;
  let epoch = 0;
  let pendingTimer;
  let sessionTimer;
  const drafts = new Map();
  let checkoutMethod = 'easy';
  let chosenPackage = ARI_PACKAGES[0];
  const selectedProfile = (state) => state.profiles.find((item) => item.id === state.selectedProfileId);
  function ownedFor(serviceId, options) {
    try { return store.currentReading(serviceId, options); }
    catch (error) { if (error.code === 'partner_required') return null; throw error; }
  }
  const route = () => { const url = new URL((location.hash || '#/').slice(1), 'https://woonari.invalid'); return { screen: url.pathname.replace(/^\//, '') || '', q: url.searchParams }; };
  function go(path, replace = false) {
    const hash = '#/' + path;
    if (replace) { history.replaceState(null, '', location.pathname + location.search + hash); render(); }
    else if (location.hash === hash) render();
    else location.hash = hash;
  }
  function notify(text) {
    const toast = container.querySelector('.j-toast');
    if (!toast) return;
    toast.textContent = text; toast.hidden = false;
    setTimeout(() => { if (toast.isConnected) toast.hidden = true; }, 3200);
  }
  function header(state, { back, title = '' } = {}) {
    const showBalance = state.authenticated && state.profiles.length && !state.requiresProfileSelection && !state.requiresBirthRegistration;
    return '<header class="j-header">' + (back ? '<button class="j-icon-button" data-go="' + esc(back) + '" aria-label="이전 화면">←</button>' : brandMark({size:'sm'})) + (title ? '<span class="j-header-title">' + esc(title) + '</span>' : '') + '<div class="j-header-end">' + (showBalance ? '<button class="j-balance" data-go="wallet" aria-label="아리머니 잔액 ' + money(state.balance) + '아리"><span class="j-ari-symbol">a</span>' + money(state.balance) + '</button>' : state.authenticated ? '<span class="j-muted">' + (state.requiresBirthRegistration || !state.profiles.length ? '사주 입력' : '사주 선택') + '</span>' : '<button class="j-text-button" data-go="login">로그인</button>') + '</div></header>';
  }
  function nav(active) {
    return '<nav class="j-nav" aria-label="주요 메뉴">' + [['fortunes','✦','운세'],['library','▣','보관함'],['wallet','ⓐ','아리머니'],['profiles','♧','내 사주']].map(([id,icon,name]) => '<button data-go="' + id + '"' + (id === active ? ' class="is-active" aria-current="page"' : '') + '><span aria-hidden="true">' + icon + '</span>' + name + '</button>').join('') + '</nav>';
  }
  function frame(state, content, { active = '', back, title = '', className = '' } = {}) {
    return '<div class="j-app ' + className + '">' + header(state, {back,title}) + '<main class="j-main" id="journey-main">' + content + '</main>' + (active ? nav(active) : '') + '<div class="j-toast" role="status" hidden></div></div>';
  }
  function intro(state) {
    return frame(state, '<section class="j-intro"><div class="j-intro-orbit" aria-hidden="true"><span>✦</span><i>✧</i><b>·</b></div><div class="j-mascot-welcome">' + thumbnail('j-welcome-mascot', '반갑게 맞이하는 운아리') + '<div class="j-speech">어서 와! 오늘의 운세를 볼까?</div></div><p class="j-eyebrow">나의 오늘을 읽는 시간, 운아리</p><h1>오늘의 운세부터,<br>내 사주 이야기까지.</h1><p class="j-intro-copy">오늘은 어떤 흐름이 기다리고 있을까?<br>사주로 알아보는 나의 운세를 만나봐.</p><button class="j-primary j-wide" data-go="signup">가입하고 내 운세 보기 ' + arrow + '</button><button class="j-intro-login" data-go="login">이미 운아리와 만났다면 <strong>로그인</strong></button><div class="j-intro-benefits"><span>✦ 오늘부터 평생까지의 운세</span><span>♡ 사랑과 인연의 이야기</span></div></section><p class="j-bottom-note">나의 운세를 살펴보고, 오늘의 한 걸음을 준비해 봐.</p>', {className:'j-app-intro'});
  }
  function authScreen(state, signup) {
    return frame(state, '<section class="j-auth-screen"><div class="j-small-mascot">' + thumbnail('', '운아리') + '</div><p class="j-eyebrow">' + (signup ? '운아리와 첫 만남' : '다시 만나서 반가워') + '</p><h1>' + (signup ? '너의 이야기가<br>궁금해.' : '우리, 지난 이야기부터<br>이어가 볼까?') + '</h1><p class="j-subtitle">' + (signup ? '간편하게 가입하고 사주를 알려줘.<br>너에게 꼭 맞는 이야기를 함께 찾아볼게.' : '로그인하고 오늘 살펴볼 사주를 골라줘.<br>구매한 운세와 대화도 그대로 기다리고 있어.') + '</p><div class="j-social-list"><button class="j-social j-social-naver" data-auth="naver" data-mode="' + (signup ? 'signup' : 'login') + '"><b>N</b>네이버로 ' + (signup ? '시작하기' : '로그인') + '</button><button class="j-social j-social-kakao" data-auth="kakao" data-mode="' + (signup ? 'signup' : 'login') + '"><b>●</b>카카오로 ' + (signup ? '시작하기' : '로그인') + '</button><button class="j-social j-social-google" data-auth="google" data-mode="' + (signup ? 'signup' : 'login') + '"><b>G</b>구글로 ' + (signup ? '시작하기' : '로그인') + '</button></div><p class="j-auth-switch">' + (signup ? '이미 가입했나요? <button data-go="login">로그인</button>' : '처음 방문했나요? <button data-go="signup">가입하기</button>') + '</p><p class="j-fine">지금은 화면 체험용 간편가입입니다.<br>실제 계정을 생성하거나 외부 서비스에 연결하지 않아요.</p></section>', {back:'intro',title:signup ? '가입하기' : '로그인'});
  }
  function birthScreen(state, q) {
    const first = state.requiresBirthRegistration || !state.profiles.length;
    const edit = first ? undefined : state.profiles.find((item) => item.id === q.get('id'));
    return frame(state, '<section class="j-onboarding"><div class="j-steps" aria-label="가입 후 사주 입력"><span class="is-done">1 <small>가입</small></span><i></i><span class="is-current">2 <small>사주 입력</small></span></div><p class="j-eyebrow">' + (edit ? '저장된 사주 수정' : first ? '우리 조금 더 알아가자' : '함께 보고 싶은 사람') + '</p><h1>' + (edit ? '사주 정보를<br>다시 살펴볼까?' : first ? '너를 더 잘 알 수 있게<br>사주를 알려줘.' : '소중한 사람의<br>사주도 함께 보자.') + '</h1><p class="j-subtitle">' + (first ? '입력은 한 번만. 다음에는 바로 운세를 볼 수 있어.' : '등록한 사주는 언제든 선택해서 볼 수 있어.') + '</p><div data-birth-form></div><p class="j-fine">체험 정보는 이 브라우저에 저장됩니다.<br>화면 확인용 예시를 입력해 주세요.</p></section>', {back:first ? '' : 'profiles', title:edit ? '사주 수정' : '사주 입력'});
  }
  function profilesScreen(state) {
    const current = selectedProfile(state);
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">함께 살펴볼 이야기</p><h1>누구의 사주를 볼까?</h1><p class="j-subtitle">' + (state.requiresProfileSelection ? '오늘 보고 싶은 사주를 선택해 줘.' : '내 사주부터 가족, 소중한 사람까지.') + '</p></div><div class="j-profile-list">' + state.profiles.map((profile) => '<div class="j-profile-card ' + (current?.id === profile.id ? 'is-selected' : '') + '"><button class="j-profile-select" data-select="' + esc(profile.id) + '" aria-pressed="' + String(current?.id === profile.id) + '"><span class="j-profile-avatar">' + (profile.relation === 'self' ? '나' : profile.relation === 'family' ? '家' : '♡') + '</span><span><strong>' + esc(profile.name) + '</strong><small>' + esc(birthText(profile.birth)) + '</small><em>' + (profile.relation === 'self' ? '본인' : profile.relation === 'family' ? '가족' : '지인') + ' · ' + (profile.birth.gender === 'male' ? '남자' : '여자') + '</em></span><span class="j-profile-radio" aria-hidden="true">' + (current?.id === profile.id ? '✓' : '') + '</span></button><div class="j-profile-tools"><button data-chart="' + esc(profile.id) + '">사주·오행 보기</button><button data-go="birth?id=' + encodeURIComponent(profile.id) + '">수정</button></div></div>').join('') + '</div><button class="j-add-profile" data-go="birth">＋ 사주 추가하기</button><button class="j-primary j-wide" data-continue-profile>이 사주로 운세 보기 ' + arrow + '</button><button class="j-logout" data-logout>로그아웃</button>', {active:state.requiresProfileSelection ? '' : 'profiles'});
  }
  function chartScreen(state, q) {
    const profile = state.profiles.find((item) => item.id === q.get('id')) || selectedProfile(state);
    const chart = store.previewSaju(profile.birth);
    const keys = [['year','태어난 해'],['month','태어난 달'],['day','태어난 날'],['hour','태어난 시']];
    const elements = [['목','木','나무','#4a9c86'],['화','火','불','#d98273'],['토','土','흙','#c9aa68'],['금','金','금속','#8b96a8'],['수','水','물','#6794b8']];
    const total = Object.values(chart.elements || {}).reduce((a,b) => a + Number(b), 0) || 1;
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">나를 이해하는 바탕</p><h1>' + esc(profile.name) + '의 사주</h1><p class="j-subtitle">' + esc(birthText(profile.birth)) + '</p></div><div class="j-pillar-grid">' + keys.map(([key,label]) => { const pillar = chart.pillars?.[key]; return '<section><span>' + label + '</span><strong>' + (key === 'hour' && profile.birth.time_unknown ? '—' : esc(pillar?.hanja || '—')) + '</strong><small>' + (key === 'hour' && profile.birth.time_unknown ? '시간 모름' : esc(pillar?.hangul || '')) + '</small></section>'; }).join('') + '</div><section class="j-panel"><h2>오행의 기운</h2><p class="j-muted">다섯 가지 기운을 한눈에 살펴봐.</p><div class="j-elements">' + elements.map(([key,symbol,name,color]) => '<div><span><b>' + symbol + '</b>' + name + '</span><div class="j-element-track"><i style="width:' + Math.round(Number(chart.elements?.[key] || 0) / total * 100) + '%;background:' + color + '"></i></div><small>' + Math.round(Number(chart.elements?.[key] || 0) / total * 100) + '%</small></div>').join('') + '</div></section><p class="j-fine">화면 확인을 위한 사주·오행 예시입니다.' + (profile.birth.time_unknown ? '<br>모르는 태어난 시각은 계산값으로 채우지 않아요.' : '') + '</p><button class="j-primary j-wide" data-go="fortunes">운세 살펴보기 ' + arrow + '</button>', {back:'profiles',active:'profiles',title:'사주·오행'});
  }
  function fortunesScreen(state) {
    const profile = selectedProfile(state);
    const groups = category === 'all' ? SERVICE_GROUPS : SERVICE_GROUPS.filter((item) => item.id === category);
    return frame(state, '<section class="j-list-welcome"><div><p class="j-eyebrow">오늘도 네 곁에, 운아리</p><h1>어떤 이야기가<br>궁금해?</h1><p>작은 힌트가 오늘의 마음을 가볍게.</p></div>' + thumbnail('j-list-mascot') + '</section><button class="j-active-profile" data-go="profiles"><span class="j-profile-avatar">' + esc(profile.name.slice(0,1)) + '</span><span><strong>' + esc(profile.name) + '의 운세</strong><small>' + esc(dateText(profile.birth)) + ' · ' + (profile.birth.calendar === 'lunar' ? '음력' : '양력') + '</small></span><span class="j-profile-change">사주 변경 ⌄</span></button><div class="j-category-tabs" role="group" aria-label="운세 분야">' + [['all','전체'],...SERVICE_GROUPS.map((item) => [item.id,item.title])].map(([id,name]) => '<button data-category="' + id + '" class="' + (category === id ? 'is-active' : '') + '" aria-pressed="' + String(category === id) + '">' + name + '</button>').join('') + '</div>' + groups.map((group) => '<section class="j-service-group"><div class="j-section-heading"><h2>' + group.title + '</h2><span>' + group.items.length + '가지 이야기</span></div><div class="j-service-grid">' + group.items.map((service,index) => { const owned = ownedFor(service.id); return '<button class="j-service-card j-service-' + group.id + (service.id === 'daily' ? ' j-service-featured' : '') + '" data-go="fortune?service=' + service.id + '"><span class="j-service-icon" aria-hidden="true">' + ICONS[service.id] + '</span><span class="j-service-label">' + (owned ? '구매한 운세' : service.id === 'daily' ? '오늘을 위한 한마디' : group.title) + '</span><h3>' + service.name + '</h3><p>' + service.blurb + '</p><span class="j-service-card-bottom">' + (owned ? '바로 읽기' : price + '원 · 단품') + '<b aria-hidden="true">↗</b></span></button>'; }).join('') + '</div></section>').join('') + '<div class="j-soft-note">' + thumbnail() + '<p>마음에 남는 운세는 보관함에.<br>궁금한 이야기는 나와 더 나눠봐.</p></div>', {active:'fortunes'});
  }
  function optionsFrom(q) {
    const options = {};
    if (q.get('date')) options.targetDate = q.get('date');
    if (q.get('year')) options.targetYear = Number(q.get('year'));
    if (q.get('partner')) options.partnerProfileId = q.get('partner');
    return options;
  }
  function serviceUrl(service, q, screen = 'fortune') {
    const params = new URLSearchParams(q); params.set('service', service.id);
    return screen + '?' + params.toString();
  }
  function fortuneScreen(state, q) {
    const service = findService(q.get('service')) || SERVICES[0];
    const profile = selectedProfile(state);
    const owned = ownedFor(service.id, optionsFrom(q));
    if (owned) return savedScreen(state, owned);
    const paired = serviceOptions(service).requiresPartner;
    const others = state.profiles.filter((item) => item.id !== profile.id);
    const addParams = new URLSearchParams(q); addParams.set('from','pair'); addParams.set('service',service.id); addParams.set('base',profile.id);
    const addPartnerRoute = 'birth?' + addParams.toString();
    const topics = TOPICS[service.id] || ['나를 위한 이야기','생활 속 작은 실천','마음에 전하는 한마디'];
    const currentYear = Number(koreanToday().slice(0,4)) + 1;
    return frame(state, '<section class="j-locked-hero"><span class="j-product-symbol" aria-hidden="true">' + ICONS[service.id] + '</span><p class="j-eyebrow">' + esc(profile.name) + '를 위한 이야기</p><h1>' + service.name + '</h1><p class="j-subtitle">' + service.blurb + '</p></section><div class="j-product-options">' + (journeyServicePeriod(service.id) === 'birth' ? '<p class="j-muted">선택한 사주를 바탕으로 보는 운세야. 같은 사주라면 다시 구매하지 않아도 돼.</p>' : serviceOptions(service).annual ? '<label>살펴볼 연도<input type="text" inputmode="numeric" maxlength="4" value="' + esc(q.get('year') || currentYear) + '" data-target-year aria-label="살펴볼 연도"></label>' : '<label>살펴볼 날짜<input type="date" value="' + esc(q.get('date') || koreanToday()) + '" data-target-date aria-label="살펴볼 날짜"></label>') + (paired ? '<label>함께 볼 사람<select data-partner aria-label="함께 볼 사람"><option value="">상대 사주 선택</option>' + others.map((person) => '<option value="' + esc(person.id) + '"' + (q.get('partner') === person.id ? ' selected' : '') + '>' + esc(person.name) + '</option>').join('') + '</select></label>' + '<button class="j-text-button" data-go="' + esc(addPartnerRoute) + '">＋ 함께 볼 사주 등록하기</button>' : '') + '</div><section class="j-locked-topics" aria-label="구매 후 볼 수 있는 운세 항목">' + topics.map((topic,i) => '<div><span class="j-topic-number">0' + (i+1) + '</span><h2>' + topic + '</h2><span aria-label="구매 후 공개">🔒</span></div>').join('') + '</section><div class="j-paywall"><div class="j-lock-mark" aria-hidden="true">✦</div><h2>너의 이야기를 열어볼까?</h2><p>이 운세만 한 번 구매하면<br>보관함에서 언제든 다시 읽을 수 있어.</p><button class="j-primary j-wide" data-checkout="' + service.id + '">' + price + '원에 운세 열기 ' + arrow + '</button><small>월 정기결제 없이, 필요한 운세만 단품으로.</small></div>', {back:'fortunes',active:'fortunes',title:'나를 위한 운세'});
  }
  function checkoutScreen(state, q) {
    const service = findService(q.get('service')) || SERVICES[0];
    const profile = selectedProfile(state);
    const owned = ownedFor(service.id, optionsFrom(q));
    if (owned) return savedScreen(state, owned);
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">너를 위한 작은 선물</p><h1>이 이야기를<br>열어볼 준비가 됐어.</h1></div><div class="j-order-card"><span class="j-order-icon">' + ICONS[service.id] + '</span><div><small>운세 단품</small><h2>' + service.name + '</h2><p>' + esc(profile.name) + ' · ' + esc(journeyServicePeriod(service.id) === 'birth' ? '사주 기준 운세' : q.get('year') || q.get('date') || koreanToday()) + '</p></div><strong>' + price + '원</strong></div><section class="j-panel"><h2>결제 수단</h2><div class="j-payment-methods"><label><input type="radio" name="payment" value="easy"' + (checkoutMethod === 'easy' ? ' checked' : '') + '>간편결제</label><label><input type="radio" name="payment" value="card"' + (checkoutMethod === 'card' ? ' checked' : '') + '>신용·체크카드</label></div></section><dl class="j-payment-total"><div><dt>운세 단품</dt><dd>' + price + '원</dd></div><div><dt>최종 결제 금액</dt><dd>' + price + '<small>원</small></dd></div></dl><ul class="j-purchase-notes"><li>구매한 운세는 보관함에 저장돼요.</li><li>같은 사주·같은 조회 기간의 운세는 다시 결제하지 않아요.</li><li>운아리와 이어지는 상담은 아리머니로 이용해요.</li></ul><p class="j-demo-payment">화면 체험용 결제입니다. 실제 금액은 청구되지 않아요.</p><button class="j-primary j-wide" data-pay-reading="' + service.id + '">' + price + '원 결제하고 열기 ' + arrow + '</button>', {back:serviceUrl(service,q),title:'운세 구매'});
  }
  function savedScreen(state, reading) {
    const service = findService(reading.serviceId);
    return frame(state, '<div class="j-reading-head"><span class="j-owned-badge">✓ 구매한 운세</span><p class="j-eyebrow">' + esc(reading.profileName) + '의 이야기</p><h1>' + esc(reading.serviceName) + '</h1><p class="j-muted">' + esc(reading.targetYear ? reading.targetYear + '년' : journeyServicePeriod(reading.serviceId) === 'birth' ? '사주 기준 운세' : reading.targetDate) + ' · 보관함에 저장됐어요</p></div><div class="j-saved-reading" data-reading-body></div><section class="j-chat-invitation">' + thumbnail('', '이야기를 기다리는 운아리') + '<div><p class="j-eyebrow">읽고 나니 더 궁금하지?</p><h2>우리 조금 더<br>이야기해 볼까?</h2><p>이 운세를 바탕으로 네 고민을 들려줘.</p></div><button class="j-primary j-wide" data-go="chat?id=' + encodeURIComponent(reading.id) + '">운아리와 상담 이어가기 ' + arrow + '</button><small>답변 1회 ' + money(CHAT_REPLY_COST) + '아리 · 현재 ' + money(state.balance) + '아리</small></section><button class="j-outline j-wide" data-go="library">보관함으로</button>', {back:'fortunes',active:'library',title:'운세 풀이'});
  }
  function libraryScreen(state) {
    const readings = store.listReadings();
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">다시 꺼내 읽는 나의 이야기</p><h1>운세 보관함</h1><p class="j-subtitle">한 번 만난 운세는 여기서 언제든.<br>다시 읽을 때는 아리머니가 들지 않아.</p></div><div class="j-library-count">보관한 운세 <strong>' + readings.length + '</strong></div>' + (readings.length ? '<div class="j-library-list">' + readings.map((reading) => '<button class="j-library-card" data-go="reading?id=' + encodeURIComponent(reading.id) + '"><span class="j-library-icon">' + ICONS[reading.serviceId] + '</span><span><small>' + esc(reading.profileName) + ' · ' + esc(reading.targetYear ? reading.targetYear + '년' : journeyServicePeriod(reading.serviceId) === 'birth' ? '사주 기준 운세' : reading.targetDate) + '</small><h2>' + esc(reading.serviceName) + '</h2><em>구매 완료 · 언제든 다시 보기</em></span><b>↗</b></button>').join('') + '</div>' : '<div class="j-empty">' + thumbnail() + '<h2>첫 이야기를 기다리고 있어.</h2><p>궁금한 운세를 골라 만나봐.<br>구매한 이야기는 여기 차곡차곡 모아둘게.</p><button class="j-primary" data-go="fortunes">운세 둘러보기</button></div>'), {active:'library'});
  }
  function walletScreen(state, q) {
    const returnId = q.get('reading');
    const transactions = (state.transactions || []).filter((item) => item.currency === 'ARI');
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">대화를 이어주는 작은 마음</p><h1>아리머니</h1><p class="j-subtitle">구매한 운세를 바탕으로<br>운아리와 마음 편히 이야기해.</p></div><section class="j-wallet-card"><span>사용할 수 있는 아리머니</span><strong>' + money(state.balance) + '<small>아리</small></strong><div><span>상담 답변 1회</span><b>' + money(CHAT_REPLY_COST) + '아리</b></div></section>' + (returnId && state.balance < CHAT_REPLY_COST ? '<p class="j-balance-warning" role="status">이야기를 이어가려면 아리머니가 필요해.<br>충전한 뒤 쓰던 대화로 바로 돌아갈게.</p>' : '') + '<section class="j-charge-section"><h2>얼마나 채워둘까?</h2><div class="j-charge-options">' + ARI_PACKAGES.map((amount,index) => '<button class="' + (chosenPackage === amount ? 'is-selected' : '') + '" data-package="' + amount + '" aria-pressed="' + String(chosenPackage === amount) + '">' + (index === 1 ? '<em>가볍게 시작하기</em>' : '') + '<strong>' + money(amount) + '<small>아리</small></strong><span>' + money(amount) + '원</span></button>').join('') + '</div><button class="j-primary j-wide" data-topup="' + chosenPackage + '">' + money(chosenPackage) + '원 결제하고 충전하기 ' + arrow + '</button><p class="j-demo-payment">체험용 충전으로 실제 금액은 청구되지 않아요.<br>답변 1회 100아리(예시 1,000토큰)는 임시 화면 기준입니다.</p></section><section class="j-history"><h2>충전·사용 내역</h2>' + (transactions.length ? '<ul>' + transactions.map((item) => { const amount = item.amount ?? (item.type === 'topup' ? item.ari : -Number(item.cost || 0)); const positive = Number(amount) > 0; return '<li><span><strong>' + esc(item.label || item.description || (positive ? '아리머니 충전' : '운아리 상담')) + '</strong><small>' + transactionDate(item.createdAt || item.at) + '</small></span><b class="' + (positive ? 'is-credit' : '') + '">' + (positive ? '+' : '−') + money(Math.abs(Number(amount))) + '아리</b></li>'; }).join('') + '</ul>' : '<p class="j-muted">충전하거나 사용한 내역이 여기에 남아요.</p>') + '</section>', {back:returnId ? 'chat?id=' + encodeURIComponent(returnId) : undefined,active:'wallet',title:returnId ? '아리머니 충전' : ''});
  }
  function completeScreen(state, q, charged) {
    const reading = q.get('id') ? store.getReading(q.get('id')) : null;
    const returnId = q.get('reading');
    const receipt = charged && state.transactions.find((item) => item.id === q.get('receipt') && item.type === 'topup' && item.currency === 'ARI');
    if ((!charged && !reading) || (charged && !receipt)) throw new Error('완료된 구매·충전 내역을 찾지 못했어. 보관함이나 아리머니에서 다시 확인해 줘.');
    return frame(state, '<section class="j-complete"><div class="j-complete-mark">✓</div>' + thumbnail('j-complete-mascot') + '<p class="j-eyebrow">' + (charged ? '이야기할 준비 완료' : '너의 이야기를 준비했어') + '</p><h1>' + (charged ? '아리머니가<br>채워졌어!' : '마음에 닿는 이야기를<br>천천히 읽어봐.') + '</h1><p class="j-subtitle">' + (charged ? '이제 궁금했던 이야기를 나눠보자.' : '구매한 운세는 보관함에 잘 넣어뒀어.<br>보고 싶을 때 언제든 다시 찾아와.') + '</p><div class="j-complete-summary"><span>' + (charged ? '현재 아리머니' : esc(reading?.serviceName || '운세 구매')) + '</span><strong>' + (charged ? money(state.balance) + '아리' : price + '원') + '</strong></div><button class="j-primary j-wide" data-go="' + (charged ? returnId ? 'chat?id=' + encodeURIComponent(returnId) : 'wallet' : 'reading?id=' + encodeURIComponent(reading?.id || '')) + '">' + (charged ? returnId ? '대화 이어가기' : '아리머니 확인하기' : '내 운세 읽기') + ' ' + arrow + '</button><button class="j-text-button" data-go="' + (charged ? 'library' : 'library') + '">운세 보관함으로</button><p class="j-fine">실제 결제가 발생하지 않는 화면 체험입니다.</p></section>', {title:charged ? '충전 완료' : '구매 완료'});
  }
  function chatScreen(state, reading) {
    const messages = reading.messages || [];
    const available = state.balance >= CHAT_REPLY_COST;
    return frame(state, '<section class="j-chat-context"><span class="j-chat-avatar">' + thumbnail('', '운아리') + '</span><div><strong>운아리</strong><small>' + esc(reading.profileName) + ' · ' + esc(reading.serviceName) + '</small></div><button data-go="reading?id=' + encodeURIComponent(reading.id) + '">운세 보기 ↗</button></section><div class="j-chat-messages" aria-live="polite"><div class="j-message j-message-assistant"><p>풀이를 읽고 어떤 생각이 들었어?<br>궁금한 부분이나 지금의 고민을 편하게 들려줘.</p><small>운아리</small></div>' + messages.map((message) => '<div class="j-message j-message-' + (message.role === 'user' ? 'user' : 'assistant') + '"><p>' + esc(message.text ?? message.content ?? '') + '</p>' + (message.role !== 'user' ? '<small>운아리' + (message.cost ? ' · ' + money(message.cost) + '아리 사용 · ' + money(message.tokens) + '토큰' : '') + '</small>' : '') + '</div>').join('') + '<div class="j-thinking" hidden>운아리가 네 이야기를 듣고 있어<span>···</span></div></div>' + (!messages.length ? '<div class="j-question-chips"><button data-question="이 내용을 생활에 어떻게 적용하면 좋을까?">생활에 어떻게 적용할까?</button><button data-question="가장 먼저 해볼 수 있는 작은 일은 뭘까?">가장 먼저 해볼 일은?</button></div>' : '') + '<div class="j-chat-compose"><div class="j-chat-cost"><span>잔액 <strong>' + money(state.balance) + '아리</strong></span><button data-go="wallet?reading=' + encodeURIComponent(reading.id) + '">충전하기 ＋</button></div>' + (!available ? '<div class="j-chat-empty-balance"><p>조금 더 이야기하려면 아리머니가 필요해.</p><button class="j-primary j-wide" data-go="wallet?reading=' + encodeURIComponent(reading.id) + '">충전하고 대화 이어가기</button></div>' : '') + '<form class="j-chat-form" data-chat-form data-reading="' + esc(reading.id) + '"><label class="j-sr-only" for="journey-message">운아리에게 보낼 이야기</label><textarea id="journey-message" rows="2" maxlength="1000" placeholder="운아리에게 고민을 들려줘…">' + esc(drafts.get(reading.id) || '') + '</textarea><button type="submit" aria-label="이야기 보내기, ' + CHAT_REPLY_COST + '아리">보내기 <small>' + CHAT_REPLY_COST + '아리</small></button></form><p class="j-fine">답변 1회 ' + CHAT_REPLY_COST + '아리 차감 · 현재 답변은 체험용 예시입니다.</p></div>', {back:'reading?id=' + encodeURIComponent(reading.id),title:'운아리와 이야기',className:'j-app-chat'});
  }
  function koreanToday() { return new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}); }
  function transactionDate(value) { try { return new Date(value).toLocaleDateString('ko-KR'); } catch { return '오늘'; } }
  function render() {
    clearTimeout(pendingTimer); clearTimeout(sessionTimer); birthForm?.destroy?.(); birthForm = null; epoch += 1;
    const state = store.read();
    if (state.authenticated && Number.isFinite(state.sessionExpiresAt)) sessionTimer=setTimeout(render,Math.max(20,Math.min(2147483647,state.sessionExpiresAt-Date.now()+30)));
    let {screen,q} = route();
    const publicScreens = new Set(['intro','signup','login']);
    if (!state.authenticated && !publicScreens.has(screen)) { screen = 'intro'; q = new URLSearchParams(); }
    else if (state.authenticated && (state.requiresBirthRegistration || !state.profiles.length)) { screen = 'birth'; q = new URLSearchParams(); }
    else if (state.authenticated && (state.requiresProfileSelection || !selectedProfile(state)) && !['profiles','birth'].includes(screen)) { screen = 'profiles'; q = new URLSearchParams(); }
    else if (!screen || state.authenticated && publicScreens.has(screen)) { screen = initialScreen || 'fortunes'; q = new URLSearchParams(); }
    if (!['intro','signup','login','birth','profiles','chart','fortunes','fortune','checkout','reading','library','wallet','complete','charged','chat'].includes(screen)) screen = state.authenticated ? 'fortunes' : 'intro';
    let html;
    let owned;
    try {
      if (screen === 'intro') html = intro(state);
      else if (screen === 'signup' || screen === 'login') html = authScreen(state, screen === 'signup');
      else if (screen === 'birth') html = birthScreen(state,q);
      else if (screen === 'profiles') html = profilesScreen(state);
      else if (screen === 'chart') html = chartScreen(state,q);
      else if (screen === 'fortunes') html = fortunesScreen(state);
      else if (screen === 'fortune') html = fortuneScreen(state,q);
      else if (screen === 'checkout') html = checkoutScreen(state,q);
      else if (screen === 'library') html = libraryScreen(state);
      else if (screen === 'wallet') html = walletScreen(state,q);
      else if (screen === 'complete' || screen === 'charged') html = completeScreen(state,q,screen === 'charged');
      else {
        owned = q.get('id') ? store.getReading(q.get('id')) : null;
        if (!owned) { go('library',true); return; }
        html = screen === 'chat' ? chatScreen(state,owned) : savedScreen(state,owned);
      }
      container.innerHTML = html;
      document.body.classList.add('journey-active');
      if (screen === 'birth') {
        const restarting = state.requiresBirthRegistration || !state.profiles.length;
        const profile = restarting ? undefined : state.profiles.find((item) => item.id === q.get('id'));
        const previousSelf = state.profiles.find((item) => item.relation === 'self');
        birthForm = createJourneyBirthForm({ document, profile:profile || null, showName:true, submitLabel:profile ? '수정하고 운세 보기' : restarting ? '입력 완료 · 내 운세 만나기' : '사주 등록하기',
          onSubmit(value) {
            const saved = store.saveProfile(restarting && value.relation === 'self' && previousSelf ? { ...value, id:previousSelf.id } : value);
            if (q.get('from') === 'pair' && state.profiles.some((item) => item.id === q.get('base'))) {
              store.selectProfile(q.get('base'));
              const params=new URLSearchParams({service:q.get('service') || 'ourgrowthluck',partner:saved.id});
              for (const key of ['date','year']) if(q.get(key)) params.set(key,q.get(key));
              go('fortune?' + params.toString());
            } else { store.selectProfile(saved.id); go('fortunes'); }
          },
          onCancel:() => { if(restarting) endSession(); else go('profiles'); } });
        container.querySelector('[data-birth-form]').append(birthForm.element);
      }
      const body = container.querySelector('[data-reading-body]');
      if (body) {
        owned ||= q.get('id') ? store.getReading(q.get('id')) : ownedFor((findService(q.get('service')) || SERVICES[0]).id,optionsFrom(q));
        if (owned) {
          const displayResult = journeyServicePeriod(owned.serviceId) === 'birth'
            ? { ...owned.result, result:{ ...owned.result.result, period_start:null, period_end:null } }
            : owned.result;
          body.append(renderFortuneResult(displayResult,findService(owned.serviceId),document));
        }
      }
      eventTarget?.scrollTo?.({top:0,behavior:'instant'});
      if (screen === 'chat') container.querySelector('.j-chat-messages')?.lastElementChild?.scrollIntoView?.({block:'end'});
    } catch (error) {
      container.innerHTML = frame(state,'<div class="j-empty"><h1>한 번만 다시 살펴볼까?</h1><p>' + esc(error.message || '화면을 준비하지 못했어.') + '</p><button class="j-primary" data-go="' + (state.authenticated ? 'fortunes' : 'intro') + '">다시 시작하기</button></div>');
    }
  }
  function purchaseOptions(service) {
    const {q} = route(); const options = optionsFrom(q);
    const date = container.querySelector('[data-target-date]')?.value;
    const year = container.querySelector('[data-target-year]')?.value;
    const partner = container.querySelector('[data-partner]')?.value;
    if (date) options.targetDate = date;
    if (year) options.targetYear = Number(year);
    if (partner) options.partnerProfileId = partner;
    if (serviceOptions(service).requiresPartner && !options.partnerProfileId) throw new Error('함께 볼 상대 사주를 먼저 선택해 줘.');
    return options;
  }
  function queryFor(service, options) {
    const params = new URLSearchParams({service:service.id});
    if (options.targetDate) params.set('date',options.targetDate);
    if (options.targetYear) params.set('year',String(options.targetYear));
    if (options.partnerProfileId) params.set('partner',options.partnerProfileId);
    return params.toString();
  }
  function endSession() {
    clearTimeout(pendingTimer);
    drafts.clear(); category='all'; checkoutMethod='easy'; chosenPackage=ARI_PACKAGES[0];
    store.logout(); go('intro',true);
  }
  async function click(event) {
    const button = event.target.closest?.('button'); if (!button || !container.contains(button)) return;
    try {
      if (button.dataset.go !== undefined) { go(button.dataset.go); return; }
      if (button.dataset.auth) { store[button.dataset.mode === 'signup' ? 'signup' : 'login'](button.dataset.auth); const state=store.read(); go(state.requiresBirthRegistration || !state.profiles.length ? 'birth' : state.requiresProfileSelection ? 'profiles' : 'fortunes'); return; }
      if (button.dataset.logout !== undefined) { endSession(); return; }
      if (button.dataset.select) { store.selectProfile(button.dataset.select); render(); return; }
      if (button.dataset.continueProfile !== undefined) { const current=selectedProfile(store.read()); if (!current) throw new Error('함께 볼 사주를 선택해 줘.'); store.selectProfile(current.id); go('fortunes'); return; }
      if (button.dataset.chart) { go('chart?id=' + encodeURIComponent(button.dataset.chart)); return; }
      if (button.dataset.category) { category=button.dataset.category; render(); return; }
      if (button.dataset.checkout) { const service=findService(button.dataset.checkout); const options=purchaseOptions(service); go('checkout?' + queryFor(service,options)); return; }
      if (button.dataset.payReading) { const service=findService(button.dataset.payReading); button.disabled=true; const reading=store.purchaseReading(service.id,optionsFrom(route().q)); go('complete?id=' + encodeURIComponent(reading.id)); return; }
      if (button.dataset.package) { chosenPackage=Number(button.dataset.package); render(); return; }
      if (button.dataset.topup) { const returnId=route().q.get('reading'); button.disabled=true; const updated=store.topUp(Number(button.dataset.topup)); const receipt=updated.transactions.find((item)=>item.type==='topup'&&item.currency==='ARI'); go('charged?receipt=' + encodeURIComponent(receipt.id) + (returnId ? '&reading=' + encodeURIComponent(returnId) : '')); return; }
      if (button.dataset.question) { const input=container.querySelector('#journey-message'); input.value=button.dataset.question; input.focus(); const id=container.querySelector('[data-chat-form]').dataset.reading; drafts.set(id,input.value); }
    } catch (error) { button.disabled=false; notify(error.message || '다시 한 번 확인해 줘.'); }
  }
  function change(event) {
    if (event.target.name === 'payment') checkoutMethod=event.target.value;
    if (event.target.matches('[data-partner],[data-target-date],[data-target-year]')) {
      const {q}=route(); const service=findService(q.get('service')); if(!service) return;
      const options=optionsFrom(q);
      const date=container.querySelector('[data-target-date]')?.value;
      const year=container.querySelector('[data-target-year]')?.value;
      const partner=container.querySelector('[data-partner]')?.value;
      if(date) options.targetDate=date;
      if(year) options.targetYear=Number(year);
      if(partner) options.partnerProfileId=partner; else delete options.partnerProfileId;
      go('fortune?' + queryFor(service,options),true);
    }
  }
  function input(event) { if (event.target.id === 'journey-message') drafts.set(container.querySelector('[data-chat-form]').dataset.reading,event.target.value); }
  async function submit(event) {
    if (!event.target.matches('[data-chat-form]')) return;
    event.preventDefault(); const form=event.target; const id=form.dataset.reading; const input=form.querySelector('textarea'); const text=input.value.trim();
    if (!text) { input.focus(); return; }
    if (store.read().balance < CHAT_REPLY_COST) { drafts.set(id,text); go('wallet?reading=' + encodeURIComponent(id)); return; }
    const currentEpoch=epoch; const send=form.querySelector('button'); send.disabled=true; input.disabled=true;
    const thinking=container.querySelector('.j-thinking'); thinking.hidden=false;
    pendingTimer=setTimeout(() => {
      if (epoch !== currentEpoch) return;
      try { store.sendMessage(id,text); drafts.delete(id); render(); container.querySelector('#journey-message')?.focus(); }
      catch(error) { send.disabled=false; input.disabled=false; thinking.hidden=true; notify(error.message || '이야기를 보내지 못했어.'); }
    },650);
  }
  function onStorage(event) { if (event.key === 'woonari:journey:v1') render(); }
  function onResume() { if (!store.read().authenticated && !['intro','signup','login',''].includes(route().screen)) render(); }
  container.addEventListener('click',click); container.addEventListener('change',change); container.addEventListener('input',input); container.addEventListener('submit',submit);
  eventTarget?.addEventListener('hashchange',render); eventTarget?.addEventListener('storage',onStorage); eventTarget?.addEventListener('focus',onResume); eventTarget?.addEventListener('pageshow',onResume); document.addEventListener('visibilitychange',onResume);
  render();
  return { render, destroy() { clearTimeout(pendingTimer); clearTimeout(sessionTimer); epoch+=1; birthForm?.destroy?.(); container.removeEventListener('click',click); container.removeEventListener('change',change); container.removeEventListener('input',input); container.removeEventListener('submit',submit); eventTarget?.removeEventListener('hashchange',render); eventTarget?.removeEventListener('storage',onStorage); eventTarget?.removeEventListener('focus',onResume); eventTarget?.removeEventListener('pageshow',onResume); document.removeEventListener('visibilitychange',onResume); } };
}
