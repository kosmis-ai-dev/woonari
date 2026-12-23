/** CR-050 / T-084: member-first mobile journey with local mock purchases. */
import { brandMark } from './brand.js';
import { SERVICES, SERVICE_GROUPS, SELF_SERVICES, findService, serviceOptions } from './services.js';
import { createJourneyStore, SINGLE_READING_PRICE, ARI_PACKAGES, CHAT_REPLY_COST, CHART_READING_SERVICE, journeyServicePeriod, journeyServiceTitle } from './journey-store.js';
import { createJourneyBirthForm } from './journey-birth.js';
import { renderFortuneResult } from './fortune-result.js';
import { mockBiorhythmTimeline } from './mock-client.js';
import MASCOT from '../images/mascot.png';
import '../css/journey.css';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const money = (value) => Number(value || 0).toLocaleString('ko-KR');
const dateText = (birth) => birth ? birth.year + '.' + String(birth.month).padStart(2, '0') + '.' + String(birth.day).padStart(2, '0') : '';
const timeText = (birth) => birth?.time_unknown ? '태어난 시간 모름' : String(birth?.hour ?? 0).padStart(2, '0') + ':' + String(birth?.minute ?? 0).padStart(2, '0');
const birthText = (birth) => dateText(birth) + ' · ' + (birth?.calendar === 'lunar' ? '음력' : '양력') + ' · ' + timeText(birth);
// Paths are drawn in the same 24-unit grid so icons do not depend on device glyphs.
const ICON_PATHS = {
  forward: 'M4 12H20M13 5L20 12L13 19',
  fortunes: 'M12 2C13 9 15 11 22 12C15 13 13 15 12 22C11 15 9 13 2 12C9 11 11 9 12 2ZM19 2V6M17 4H21',
  'about-me': 'M16 8A4 4 0 1 1 8 8A4 4 0 1 1 16 8ZM4 21C4 12 20 12 20 21',
  library: 'M12 6Q8 3 2 4V19Q8 18 12 21Q16 18 22 19V4Q16 3 12 6V21',
  wallet: 'M20 8V6H5A2 2 0 0 1 5 2H17V6M3 4V18Q3 21 6 21H20V16M21 10H16A3 3 0 1 0 16 16H21ZM16 13H16.2',
  chart: 'M12 2L16 6L12 10L8 6ZM6 8L10 12L6 16L2 12ZM18 8L22 12L18 16L14 12ZM12 14L16 18L12 22L8 18Z',
  daily: 'M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12ZM12 2V5M12 19V22M2 12H5M19 12H22M5 5L7 7M17 17L19 19M5 19L7 17M17 7L19 5',
  yearly: 'M5 5H19Q21 5 21 7V19Q21 21 19 21H5Q3 21 3 19V7Q3 5 5 5ZM7 3V7M17 3V7M3 10H21M12 13V18M9.5 15.5H14.5',
  lifetime: 'M10 3A9 9 0 1 0 21 14A8 8 0 0 1 10 3ZM17 3V9M14 6H20',
  wealth: 'M3 8L7 4H17L21 8L12 21ZM3 8H21M7 4L12 21L17 4',
  studentluck: 'M3 21L4 16L17 3Q18 2 19 3L21 5Q22 6 21 7L8 20ZM14 6L18 10M4 16L8 20M13 21H21',
  meetluck: 'M13 12A5.5 5.5 0 1 1 2 12A5.5 5.5 0 1 1 13 12ZM22 12A5.5 5.5 0 1 1 11 12A5.5 5.5 0 1 1 22 12Z',
  sweetluck: 'M12 20C9 17 3 14 3 9C3 3 10 3 12 7C14 3 21 3 21 9C21 14 15 17 12 20Z',
  love: 'M2 5H22V19H2ZM2 5L12 13L22 5M2 19L9 11M22 19L15 11',
  ddiluck: 'M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12ZM12 2V6M12 18V22M2 12H6M18 12H22M15 9L13 13L9 15L11 11Z',
  ourgrowthluck: 'M12 21V13Q12 5 21 4Q21 14 12 14M12 17Q3 17 3 8Q12 8 12 17M7 21H17',
  humanorganizationmanagement: 'M15 5A3 3 0 1 1 9 5A3 3 0 1 1 15 5ZM8 18A3 3 0 1 1 2 18A3 3 0 1 1 8 18ZM22 18A3 3 0 1 1 16 18A3 3 0 1 1 22 18ZM10 8L6 15M14 8L18 15M8 18H16',
  flowerluck: 'M12 20Q3 15 12 3Q21 15 12 20ZM8 10L2 8Q2 20 12 20Q22 20 22 8L16 10',
  jewelryluck: 'M12 2L20 9L12 22L4 9ZM4 9H20M12 2L9 9L12 22L15 9Z',
  preluck: 'M5 6A9 9 0 1 1 3 14M5 2V7H10M12 7V12L16 14',
  biorhythm: 'M2 12H6L9 4L14 20L17 12H22',
};
function iconFor(key) {
  const path = Object.hasOwn(ICON_PATHS, key) ? ICON_PATHS[key] : ICON_PATHS.fortunes;
  return '<svg class="j-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
}

const TOPICS = {"daily": ["오늘의 흐름", "일과 배움", "돈과 소비", "사람과 마음"], "yearly": ["한 해의 큰 흐름", "일과 목표", "돈과 생활", "사랑과 관계", "몸과 마음", "변화를 앞두고", "올해의 작은 실천"], "lifetime": ["나의 길을 알아가기", "오래 이어갈 관계", "생활의 바탕"], "wealth": ["돈이 머무는 습관", "소비를 결정할 때", "앞으로의 준비"], "studentluck": ["집중을 시작하는 방법", "공부의 리듬", "함께 배우는 시간"], "meetluck": ["첫 대화를 열 때", "서로를 알아가는 속도", "만남 뒤의 한마디"], "sweetluck": ["내가 편안한 사랑", "다름을 만났을 때", "오래 나눌 마음"], "love": ["지금 내 마음", "마음을 전하는 말", "나를 돌보는 시간"], "ddiluck": ["비슷해서 편한 사이", "달라서 배우는 사이", "관계를 이어가는 기준"], "ourgrowthluck": ["서로에게 힘이 되는 장면", "다른 속도를 맞추기", "함께 만드는 작은 목표"], "humanorganizationmanagement": ["대화의 시작", "함께 일할 때", "나의 경계 지키기"], "flowerluck": ["나를 닮은 꽃 이야기", "일상에서 피어나는 모습", "오늘의 작은 선물"], "jewelryluck": ["빛에 담긴 이야기", "내가 지키고 싶은 가치", "빛나는 일상 만들기"], "preluck": ["상상 속의 한 장면", "이야기에서 찾는 나", "오늘로 이어지는 선택"], "biorhythm": ["몸의 리듬", "마음의 리듬", "생각의 리듬"]};
const thumbnail = (className = '', alt = '') => '<img class="' + className + '" src="' + MASCOT + '" alt="' + alt + '" width="804" height="804">';
const PROFILE_DESTINATIONS = { fortunes: '운세', 'about-me': '나를 알아보기', chart: '내 사주', library: '보관함', wallet: '아리머니' };
const profileDestination = (q) => Object.hasOwn(PROFILE_DESTINATIONS, q.get('from')) ? q.get('from') : 'fortunes';
const profileContext = (q) => q.has('from') ? 'from=' + profileDestination(q) : '';
const profilesPath = (q) => profileContext(q) ? 'profiles?' + profileContext(q) : 'profiles';
const ELEMENTS = [
  { key: '목', symbol: '木', name: '나무', theme: '시작', color: '#367e66', description: '봄에 싹을 틔우는 나무처럼 새로운 움직임이 시작되는 모습을 나타내요.' },
  { key: '화', symbol: '火', name: '불', theme: '성장', color: '#b34c63', description: '여름의 열기와 불꽃처럼 시작한 일이 자라고 활기를 띠는 모습을 나타내요.' },
  { key: '토', symbol: '土', name: '흙', theme: '조화', color: '#9b6d30', description: '계절이 바뀔 때의 흙처럼 서로 다른 흐름이 만나 자리를 잡는 모습을 나타내요.' },
  { key: '금', symbol: '金', name: '쇠', theme: '수확', color: '#666985', description: '가을에 열매를 거두듯 자라난 것을 모아 정리하는 모습을 나타내요.' },
  { key: '수', symbol: '水', name: '물', theme: '저장', color: '#426f9a', description: '겨울에 씨앗이 다음 계절을 기다리듯 힘을 간직하는 모습을 나타내요.' },
];
const RHYTHMS = [
  { key: 'physical', label: '몸', days: 23, color: '#ad2858', dash: [] },
  { key: 'emotional', label: '감성', days: 28, color: '#176d70', dash: [6, 3] },
  { key: 'intellectual', label: '지성', days: 33, color: '#6952a5', dash: [2, 3] },
];
const arrow = '<span class="j-forward" aria-hidden="true">' + iconFor('forward') + '</span>';
// All eleven illustrations use the same gold ink and a 168 × 124 drawing area.
const stars = '<path fill="currentColor" stroke="none" d="M31 23Q32 30 38 31Q32 32 31 39Q30 32 24 31Q30 30 31 23ZM137 18L139 23L144 25L139 27L137 32L135 27L130 25L135 23ZM146 58L149 62L146 66L143 62Z"/>';
const glints = '<path d="M13 99H49M57 99H139M42 106H74M82 106H121M69 113H99" opacity=".68"/>';
const cardArt = {
  daily: `
  <path d="M24 78a60 60 0 0 1 120 0" stroke-opacity=".46"/>
  <path d="M36 78a48 48 0 0 1 96 0" stroke-width="11" stroke-dasharray="1 5.28" stroke-linecap="butt" stroke-opacity=".8"/>
  <path d="M47 78a37 37 0 0 1 74 0Z" fill="currentColor" fill-opacity=".12"/>
  <path d="M55 78a29 29 0 0 1 58 0Z" fill="currentColor" fill-opacity=".93"/>
  <path d="M18 78H150M33 85H110M118 85H140M51 92H73M81 92H124M67 99H108M78 106H96" stroke-width="1.4"/>
  <path d="M4 65H43M14 59H31M123 54H160M139 48H154" stroke-opacity=".78"/>
  <path d="M84 8Q85 17 92 18Q85 19 84 28Q83 19 76 18Q83 17 84 8ZM38 22Q39 28 44 29Q39 30 38 36Q37 30 32 29Q37 28 38 22ZM137 22L139 26L143 28L139 30L137 34L135 30L131 28L135 26Z" fill="currentColor" stroke="none"/>
  `,
  yearly: `${stars}
    <circle cx="84" cy="58" r="47" opacity=".5" stroke-dasharray="1 4"/>
    <path d="M94 22A30 30 0 1 0 114 65Q78 60 94 22Z" fill="currentColor" fill-opacity=".87"/>
    <path d="M108 31Q110 40 119 42Q110 44 108 53Q106 44 97 42Q106 40 108 31Z" fill="currentColor"/>
    <path d="M10 91H99M67 84H31Q23 84 23 78T33 73Q40 57 55 73H72M94 84H144Q153 84 153 78T143 73Q134 64 126 75H115M112 91H157"/>
    ${glints}`,
  lifetime: `${stars}
    <circle cx="106" cy="37" r="15" fill="currentColor" fill-opacity=".85"/>
    <path d="M12 89L56 40L74 58L88 46L139 90ZM36 63L56 40L74 58L61 53L57 59L51 54Z" fill="currentColor" fill-opacity=".14"/>
    <path d="M14 90H154L129 61L119 72M22 90L45 69L56 77L79 55L94 71M53 90L95 61L135 90M82 71L95 61L110 72L96 69L91 73Z" stroke-width="1.5"/>
    <path d="M14 49H36M26 43H40M119 45H145M126 51H156"/>${glints}`,
  wealth: `${stars}
    <path d="M36 77V93C36 102 92 102 92 93V77M36 85C36 94 92 94 92 85" fill="currentColor" fill-opacity=".12"/>
    <ellipse cx="64" cy="77" rx="28" ry="7"/>
    <circle cx="94" cy="54" r="34" fill="currentColor" fill-opacity=".16" stroke-width="2"/>
    <circle cx="94" cy="54" r="28"/><circle cx="94" cy="54" r="23" stroke-dasharray="1 4"/>
    <path d="M83 43H105V65H83Z" fill="currentColor" fill-opacity=".75"/>
    <path d="M12 98H34M95 98H152M52 106H116M23 61H39M31 53V69M136 75V89M129 82H143"/>`,
  studentluck: `${stars}
    <path d="M84 99Q63 86 25 92V45L32 45M84 99Q105 86 143 92V45H136"/>
    <path d="M84 95Q67 80 32 84V36Q66 31 84 48Q102 31 136 36V84Q101 80 84 95Z" fill="currentColor" fill-opacity=".12" stroke-width="1.7"/>
    <path d="M84 48V95M42 48Q61 47 74 56M42 57Q61 56 74 65M42 66Q58 65 66 70M94 56Q107 47 126 48M94 65Q107 56 126 57M94 74Q107 65 126 66"/>
    <path d="M84 8Q86 22 97 24Q86 26 84 39Q82 26 71 24Q82 22 84 8Z" fill="currentColor"/>
    <path d="M62 18L68 25M106 18L100 25M43 103H70M98 103H125"/>`,
  meetluck: `${stars}
    <path d="M84 103C66 89 26 69 26 45C26 13 67 6 84 33C101 6 142 13 142 45C142 69 102 89 84 103Z" stroke-dasharray="2 4"/>
    <path d="M84 91C62 76 39 62 39 45C39 21 71 20 84 48C97 20 129 21 129 45C129 62 106 76 84 91Z" fill="currentColor" fill-opacity=".17" stroke-width="1.8"/>
    <path d="M9 82Q45 82 84 59T157 38M84 49L87 56L94 59L87 62L84 69L81 62L74 59L81 56Z" fill="currentColor"/>
    <path d="M45 103H67M101 103H123M62 111H106"/>`,
  sweetluck: `${stars}
    <g stroke-width="1.6" fill="currentColor" fill-opacity=".08">
      <circle cx="62" cy="65" r="32"/><circle cx="106" cy="65" r="32"/>
    </g>
    <circle cx="62" cy="65" r="26"/><circle cx="106" cy="65" r="26"/>
    <path d="M71 20L78 12H90L97 20L84 36ZM71 20H97M78 12L84 36L90 12" fill="currentColor" fill-opacity=".4"/>
    <path d="M15 65H41M127 65H153M52 106H116M69 112H99"/>`,
  love: `${stars}
    <path d="M33 50L84 13L135 50V102H33Z" fill="currentColor" fill-opacity=".1"/>
    <path d="M47 59V33H121V59M33 50L84 84L135 50M33 102L71 76M135 102L97 76" stroke-width="1.7"/>
    <path d="M84 67C79 62 68 57 68 50C68 41 80 40 84 48C88 40 100 41 100 50C100 57 89 62 84 67Z" fill="currentColor"/>
    <path d="M11 65H25M16 71H25M142 82H158M142 88H151M52 110H116"/>`,
  ddiluck: `${stars}
    <circle cx="84" cy="62" r="50"/><circle cx="84" cy="62" r="43" stroke-dasharray="1.5 21.015" stroke-width="8"/>
    <circle cx="84" cy="62" r="36"/>
    <path d="M84 26A18 18 0 0 1 84 62A18 18 0 0 0 84 98A36 36 0 0 0 84 26Z" fill="currentColor" fill-opacity=".28"/>
    <circle cx="84" cy="44" r="5" fill="currentColor"/><circle cx="84" cy="80" r="5"/>
    <path d="M9 62H33M135 62H159M22 92L27 97L22 102L17 97ZM146 92L151 97L146 102L141 97Z"/>`,
  ourgrowthluck: `${stars}
    <path d="M84 95C84 65 63 53 48 45M84 95C84 67 103 47 122 38M84 95V37" stroke-width="2"/>
    <path d="M84 75Q39 85 36 41Q73 33 84 75ZM87 68Q90 25 132 28Q132 66 87 68ZM84 51Q62 33 84 9Q106 33 84 51Z" fill="currentColor" fill-opacity=".2"/>
    <path d="M31 97Q84 77 137 97M55 97Q84 88 113 97M14 97H154M43 104H125M67 111H101"/>
    <path d="M26 63V79M18 71H34M132 72H148M140 64V80"/>`,
  humanorganizationmanagement: `${stars}
    <ellipse cx="84" cy="65" rx="67" ry="32" transform="rotate(-24 84 65)" opacity=".52"/>
    <circle cx="84" cy="62" r="47" stroke-dasharray="1 4"/>
    <path d="M30 76L61 39L98 53L125 29M30 76L76 93L98 53L137 83L76 93L61 39" stroke-width="1.5"/>
    <g fill="currentColor"><circle cx="30" cy="76" r="4"/><circle cx="61" cy="39" r="5"/><circle cx="76" cy="93" r="4"/><circle cx="137" cy="83" r="5"/><circle cx="125" cy="29" r="3"/>
    <path d="M98 37Q100 51 113 53Q100 55 98 69Q96 55 83 53Q96 51 98 37Z"/></g>`,
};
const price = money(SINGLE_READING_PRICE);

function biorhythmGraph(result) {
  const values = result.calculations[0].values;
  return '<figure class="j-rhythm-figure"><figcaption>오늘 기준 15일 흐름</figcaption>' +
    '<div class="j-rhythm-plot"><div class="j-rhythm-scale" aria-hidden="true"><span>+100</span><span>0</span><span>−100</span></div>' +
    '<canvas width="572" height="264" role="img" aria-label="일주일 전부터 일주일 뒤까지의 몸·감성·지성 바이오리듬. 중앙 세로선은 오늘입니다." data-rhythm-birth="' +
    esc(result.saju.solar_birth) + '" data-rhythm-date="' + esc(result.period_start) + '">오늘 수치는 그래프 아래에 표시됩니다.</canvas>' +
    '<div class="j-rhythm-axis"><span>7일 전</span><strong>오늘</strong><span>7일 뒤</span></div></div>' +
    '<dl class="j-self-rhythms">' + RHYTHMS.map(({key,label,days,color}) =>
      '<div style="--rhythm-color:' + color + '"><dt><i class="j-rhythm-key j-rhythm-' + key + '" aria-hidden="true"></i>' + label + '</dt><dd>' +
      esc(values[key] > 0 ? '+' + values[key] : values[key]) + '</dd><dd class="j-rhythm-period">' + days + '일 주기</dd></div>').join('') + '</dl></figure>';
}

function drawBiorhythm(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const series = mockBiorhythmTimeline(canvas.dataset.rhythmBirth, canvas.dataset.rhythmDate);
  const left = 0, right = 277, top = 12, bottom = 120;
  const x = (index) => left + (right - left) * index / (series.length - 1);
  const y = (value) => top + (100 - value) / 200 * (bottom - top);
  context.scale(2, 2);
  context.lineCap = 'round';
  for (const value of [100, 0, -100]) {
    context.strokeStyle = value === 0 ? '#cba2b1' : '#e9d8de';
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.stroke();
  }
  const today = Math.floor(series.length / 2);
  context.strokeStyle = '#b08797';
  context.beginPath();
  context.moveTo(x(today), top);
  context.lineTo(x(today), bottom);
  context.stroke();
  for (const {key,color,dash} of RHYTHMS) {
    context.strokeStyle = color;
    context.lineWidth = 2.25;
    context.setLineDash(dash);
    context.beginPath();
    context.moveTo(x(0), y(series[0][key].value));
    for (const [index, rhythms] of series.entries()) context.lineTo(x(index), y(rhythms[key].value));
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.arc(x(today), y(series[today][key].value), 3.4, 0, 2 * Math.PI);
    context.fillStyle = color;
    context.fill();
    context.strokeStyle = '#fff';
    context.lineWidth = 1;
    context.stroke();
  }
}

export function mountJourney({ container, store = createJourneyStore(), initialScreen = '', document = globalThis.document, location = globalThis.location, history = globalThis.history, eventTarget = globalThis.window } = {}) {
  for (const link of document.querySelectorAll('[data-member-font]')) {
    if (link.sheet) link.media = 'all';
    else link.addEventListener('load', () => { link.media = 'all'; }, { once:true });
  }
  let category = 'all';
  let profileChoice;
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
  function header(state, { back, title = '', active, profileControls } = {}) {
    const showBalance = state.authenticated && state.profiles.length && !state.requiresProfileSelection && !state.requiresBirthRegistration;
    const profile = profileControls && selectedProfile(state);
    const from = Object.hasOwn(PROFILE_DESTINATIONS, active) ? active : 'fortunes';
    const profileButton = profile ? '<button class="j-header-profile" data-go="profiles?from=' + from +
      '" aria-label="사주 변경·추가. 현재 ' + esc(profile.name) + '"><span><small>사주 변경·추가</small><strong>' +
      esc(profile.name) + '</strong></span><i aria-hidden="true">⌄</i></button>' : '';
    const balance = '<button class="j-balance" data-go="wallet" aria-label="아리머니 잔액 ' + money(state.balance) +
      '아리"><span class="j-ari-symbol" aria-hidden="true">a</span>' + money(state.balance) + '</button>';
    const guestAction = state.authenticated ? '<span class="j-muted">' +
      (state.requiresBirthRegistration || !state.profiles.length ? '사주 입력' : '사주 선택') +
      '</span>' : '<button class="j-text-button" data-go="login">로그인</button>';
    return '<header class="j-header">' + (back ? '<button class="j-icon-button" data-go="' + esc(back) +
      '" aria-label="이전 화면">←</button>' : brandMark({size:'sm'})) + (title ? '<span class="j-header-title">' +
      esc(title) + '</span>' : '') + '<div class="j-header-end">' + (showBalance ? profileButton + balance : guestAction) + '</div></header>';
  }
  function nav(active) {
    const items = [['fortunes','운세'],['about-me','나를 알아보기'],['library','보관함'],['wallet','아리머니'],['chart','내 사주']];
    return '<nav class="j-nav" aria-label="주요 메뉴">' + items.map(([id,name]) =>
      '<button data-go="' + id + '"' + (id === active ? ' class="is-active" aria-current="page"' : '') +
      '><span aria-hidden="true">' + iconFor(id) + '</span>' + name + '</button>'
    ).join('') + '</nav>';
  }
  function frame(state, content, { active = '', back, title = '', className = '', profileControls = true } = {}) {
    return '<div class="j-app ' + className + '">' + header(state, {back,title,active,profileControls}) + '<main class="j-main" id="journey-main">' + content + '</main>' + (active ? nav(active) : '') + '<div class="j-toast" role="status" hidden></div></div>';
  }
  function intro(state) {
    const orbit = '<svg class="j-intro-orbit" viewBox="0 0 280 280" aria-hidden="true" fill="none" stroke="currentColor">' +
      '<circle cx="140" cy="140" r="128" opacity=".5"/><circle cx="140" cy="140" r="119" opacity=".45" stroke-dasharray="1 5.23" stroke-width="3"/>' +
      '<path fill="currentColor" d="M29 64Q30 75 39 76Q30 77 29 88Q28 77 19 76Q28 75 29 64ZM251 191Q252 203 261 204Q252 205 251 217Q250 205 241 204Q250 203 251 191Z"/>' +
      '</svg>';
    return frame(state, '<section class="j-intro"><div class="j-mascot-welcome">' + orbit + thumbnail('j-welcome-mascot', '반갑게 맞이하는 운아리') + '<div class="j-speech">어서 와! 오늘의 운세를 볼까?</div></div><p class="j-eyebrow">나의 오늘을 읽는 시간, 운아리</p><h1>오늘의 운세부터,<br>내 사주 이야기까지.</h1><p class="j-intro-copy">오늘은 어떤 흐름이 기다리고 있을까?<br>사주로 알아보는 나의 운세를 만나봐.</p><button class="j-primary j-wide" data-go="signup">가입하고 내 운세 보기 ' + arrow + '</button><button class="j-intro-login" data-go="login">이미 운아리와 만났다면 <strong>로그인</strong></button><div class="j-intro-benefits"><span>' + iconFor('fortunes') + '오늘부터 평생까지의 운세</span><span>' + iconFor('sweetluck') + '사랑과 인연의 이야기</span></div></section><p class="j-bottom-note">나의 운세를 살펴보고, 오늘의 한 걸음을 준비해 봐.</p>', {className:'j-app-intro'});
  }
  function authScreen(state, signup) {
    return frame(state, '<section class="j-auth-screen"><div class="j-small-mascot">' + thumbnail('', '운아리') + '</div><p class="j-eyebrow">' + (signup ? '운아리와 첫 만남' : '다시 만나서 반가워') + '</p><h1>' + (signup ? '너의 이야기가<br>궁금해.' : '우리, 지난 이야기부터<br>이어가 볼까?') + '</h1><p class="j-subtitle">' + (signup ? '간편하게 가입하고 사주를 알려줘.<br>너에게 꼭 맞는 이야기를 함께 찾아볼게.' : '로그인하고 오늘 살펴볼 사주를 골라줘.<br>보관함의 운세와 대화도 이어서 볼 수 있어.') + '</p><div class="j-social-list"><button class="j-social j-social-naver" data-auth="naver" data-mode="' + (signup ? 'signup' : 'login') + '"><b>N</b>네이버로 ' + (signup ? '시작하기' : '로그인') + '</button><button class="j-social j-social-kakao" data-auth="kakao" data-mode="' + (signup ? 'signup' : 'login') + '"><b>●</b>카카오로 ' + (signup ? '시작하기' : '로그인') + '</button><button class="j-social j-social-google" data-auth="google" data-mode="' + (signup ? 'signup' : 'login') + '"><b>G</b>구글로 ' + (signup ? '시작하기' : '로그인') + '</button></div><p class="j-auth-switch">' + (signup ? '이미 가입했나요? <button data-go="login">로그인</button>' : '처음 방문했나요? <button data-go="signup">가입하기</button>') + '</p><p class="j-fine">지금은 화면 체험용 간편가입입니다.<br>실제 계정을 생성하거나 외부 서비스에 연결하지 않아요.</p></section>', {back:'intro',title:signup ? '가입하기' : '로그인'});
  }
  function birthScreen(state, q) {
    const first = state.requiresBirthRegistration || !state.profiles.length;
    const edit = first ? undefined : state.profiles.find((item) => item.id === q.get('id'));
    return frame(state, '<section class="j-onboarding"><div class="j-steps" aria-label="가입 후 사주 입력"><span class="is-done">1 <small>가입</small></span><i></i><span class="is-current">2 <small>사주 입력</small></span></div><p class="j-eyebrow">' + (edit ? '저장된 사주 수정' : first ? '우리 조금 더 알아가자' : '함께 보고 싶은 사람') + '</p><h1>' + (edit ? '사주 정보를<br>다시 살펴볼까?' : first ? '너를 더 잘 알 수 있게<br>사주를 알려줘.' : '소중한 사람의<br>사주도 함께 보자.') + '</h1><p class="j-subtitle">' + (first ? '입력은 한 번만. 다음에는 바로 운세를 볼 수 있어.' : '등록한 사주는 언제든 선택해서 볼 수 있어.') + '</p><div data-birth-form></div><p class="j-fine">체험 정보는 이 브라우저에 저장됩니다.<br>화면 확인용 예시를 입력해 주세요.</p></section>', {back:first ? '' : profilesPath(q), title:edit ? '사주 수정' : '사주 입력', profileControls:false});
  }
  function profilesScreen(state, q) {
    const choice = state.profiles.find(({ id }) => id === profileChoice) || selectedProfile(state);
    const context = profileContext(q);
    const destination = profileDestination(q);
    const cards = state.profiles.map((profile) => {
      const isSelected = choice?.id === profile.id;
      const relation = profile.relation === 'self' ? '본인' : profile.relation === 'family' ? '가족' : '지인';
      const icon = { 본인:'나', 가족:'家', 지인:'♡' }[relation];
      const editPath = 'birth?id=' + encodeURIComponent(profile.id) + (context ? '&' + context : '');
      return '<div class="j-profile-card' + (isSelected ? ' is-selected' : '') + '"><button class="j-profile-select" data-select="' +
        esc(profile.id) + '" aria-pressed="' + String(isSelected) + '"><span class="j-profile-avatar" aria-hidden="true">' + icon +
        '</span><span><strong>' + esc(profile.name) + '</strong><small>' + esc(birthText(profile.birth)) + '</small><em>' +
        relation + ' · ' + (profile.birth.gender === 'male' ? '남자' : '여자') +
        '</em></span><span class="j-profile-radio" aria-hidden="true">' + (isSelected ? '✓' : '') +
        '</span></button><div class="j-profile-tools"><button data-go="' + esc(editPath) +
        '" aria-label="' + esc(profile.name) + ' 사주 수정">수정</button></div></div>';
    }).join('');
    const addPath = 'birth' + (context ? '?' + context : '');
    const continueText = destination === 'about-me' ? '이 사주로 나를 알아보기'
      : destination === 'chart' ? '이 사주의 오행 보기'
      : destination === 'fortunes' ? '이 사주로 운세 보기' : '이 사주로 계속하기';
    return frame(state, '<div class="j-page-heading"><h1>사주 선택</h1><p class="j-subtitle">볼 사람의 사주를 고르거나 새로 추가해 줘.</p></div>' +
      '<button class="j-add-profile" data-go="' + esc(addPath) + '">＋ 사주 추가하기</button><div class="j-profile-list">' +
      cards + '</div><button class="j-primary j-wide" data-continue-profile>' + continueText + ' ' + arrow +
      '</button><button class="j-logout" data-logout>로그아웃</button>', {
        back: state.requiresProfileSelection ? '' : destination, title: state.requiresProfileSelection ? '' : '사주 관리', profileControls:false,
      });
  }
  function chartScreen(state, q) {
    const current = selectedProfile(state);
    const profile = state.profiles.find((item) => item.id === q.get('id')) || current;
    const isSelected = profile.id === current.id;
    const readingAction = (focus) => 'data-chart-focus="' + focus + '" data-chart-profile="' + esc(profile.id) + '"';
    const chart = store.previewSaju(profile.birth);
    const pillars = [['year','태어난 해'],['month','태어난 달'],['day','태어난 날'],['hour','태어난 시']].map(([key,label]) => {
      const pillar = chart.pillars?.[key];
      return '<section><span>' + label + '</span><strong>' + esc(pillar?.hanja || '—') +
        '</strong><small>' + esc(key === 'hour' && profile.birth.time_unknown ? '시간 모름' : pillar?.hangul || '') + '</small></section>';
    }).join('');
    const counts = ELEMENTS.map(({key}) => Number(chart.elements?.[key] || 0));
    const total = counts.reduce((sum,count) => sum + count, 0);
    const greatest = Math.max(...counts);
    const leading = ELEMENTS.filter((_, index) => counts[index] === greatest).map(({key,name}) => key + '(' + name + ')');
    const balance = !total ? '표시할 오행 값이 없어요.' : leading.length === ELEMENTS.length
      ? '이 예시에서는 다섯 기운이 같은 비율이에요.'
      : '<strong>' + leading.join('·') + '</strong>의 비중이 이 예시에서 가장 커요.';
    const rows = ELEMENTS.map(({key,symbol,name,theme,color,description}, index) => {
      const count = counts[index];
      const percent = total ? Math.round(count / total * 100) : 0;
      const descriptionId = 'j-element-description-' + key;
      const content = '<span class="j-element-heading"><span class="j-element-symbol" aria-hidden="true">' + symbol +
        '</span><span class="j-element-title">' + key + '(' + name + ') <small>' + theme + '</small></span><strong>' +
        count + '개 · ' + percent + '%</strong></span>' +
        '<span class="j-element-track" aria-hidden="true"><i style="width:' + percent + '%"></i></span>' +
        '<span class="j-element-description" id="' + descriptionId + '">' + description + '</span>';
      return '<li class="j-element-detail' + (isSelected ? ' j-element-interactive' : '') + '" style="--element-color:' + color + '">' +
        (isSelected ? '<button class="j-element-action" ' + readingAction(key) + ' aria-label="' + key + '(' + name +
          ') 개인 풀이 보기" aria-describedby="' + descriptionId + '">' + content +
          '<span class="j-element-action-label">내 사주에서 보기 ' + arrow + '</span></button>' : content) + '</li>';
    }).join('');
    const unknown = profile.birth.time_unknown ? ' 태어난 시각을 몰라 시 기둥은 비워뒀어요.' : '';
    return frame(state, '<div class="j-page-heading"><h1>' + esc(profile.name) + '의 사주</h1><p class="j-subtitle">' +
      esc(birthText(profile.birth)) + '</p></div><section class="j-chart-pillars"><h2>사주 네 기둥</h2>' +
      '<p class="j-muted">태어난 해·달·날·시를 두 글자씩 적어 네 기둥으로 읽어요.' + unknown +
      '</p><div class="j-pillar-grid">' + pillars + '</div>' + (isSelected ? '<button class="j-primary j-wide j-chart-reading" ' +
        readingAction('all') + '>사주 전체 풀이 보기 ' + arrow + '</button>' : '') +
      '</section><section class="j-panel j-elements-panel"><h2>오행의 기운</h2>' +
      '<p class="j-element-overview">' + balance + '</p><p class="j-muted">위에 표시한 글자를 다섯 기운으로 나눠 세었어요. 비율은 반올림했으며, 각 기운의 뜻은 전통적인 상징으로 읽어요.</p>' +
      '<ul class="j-elements">' + rows + '</ul>' +
      '</section><p class="j-fine">사주와 오행 수치는 화면 체험용 예시입니다.</p>', {
        back: q.has('id') ? profilesPath(q) : '', active:'chart',
      });
  }
  function aboutMeScreen(state) {
    const cards = store.selfReadings().map(({ service, result }) => {
      const values = result.result.calculations[0]?.values;
      const symbol = values?.flower_name || values?.stone_name;
      const rhythm = service.id === 'biorhythm' ? biorhythmGraph(result.result) : '';
      const sections = result.interpretation.sections.map(({ topic, text }) =>
        '<div><h3>' + esc(topic) + '</h3><p>' + esc(text) + '</p></div>').join('');
      return '<article class="j-self-card"><div class="j-self-card-title"><span class="j-service-icon" aria-hidden="true">' + iconFor(service.id) + '</span><h2>' + esc(service.name) + '</h2></div>' +
        (symbol ? '<strong class="j-self-symbol">' + esc(symbol) + '</strong>' : '') + rhythm +
        '<p>' + esc(result.interpretation.summary) + '</p><details><summary>이야기 더 보기</summary>' + sections + '</details></article>';
    }).join('');
    return frame(state, '<div class="j-page-heading"><h1>나를 알아보기</h1></div><div class="j-self-list">' + cards + '</div><p class="j-fine">선택한 사주로 확인하는 화면 체험용 풀이입니다.</p>', {active:'about-me'});
  }
  function serviceCard(service, group) {
    const free = service.id === 'daily';
    const owned = !free && ownedFor(service.id);
    const label = free ? '매일 무료' : owned ? '구매한 운세' : group.title;
    const action = free ? '오늘 운세 보기' : owned ? '바로 읽기' : price + '원 · 단품';
    const art = '<svg class="j-card-art" viewBox="0 0 168 124" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
      cardArt[service.id] + '</svg>';
    return '<button class="j-service-card" data-service="' + service.id + '" data-go="fortune?' + queryFor(service, {targetYear:service.featuredYear}) +
      '"><span class="j-service-label">' + label + '</span><h3>' + journeyServiceTitle(service) + '</h3><p>' + service.blurb +
      '</p>' + art + '<span class="j-service-card-bottom">' + action + arrow + '</span></button>';
  }
  function fortunesScreen(state) {
    const fortuneGroups = SERVICE_GROUPS.filter((item) => item.id !== 'self');
    const groups = category === 'all' ? fortuneGroups : fortuneGroups.filter((item) => item.id === category);
    return frame(state, '<section class="j-list-welcome"><div><p class="j-eyebrow">오늘도 네 곁에, 운아리</p><h1>어떤 이야기가<br>궁금해?</h1><p>작은 힌트가 오늘의 마음을 가볍게.</p></div>' + thumbnail('j-list-mascot') + '</section>' + '<div class="j-category-tabs" role="group" aria-label="운세 분야">' + [['all','전체'],...fortuneGroups.map((item) => [item.id,item.title])].map(([id,name]) => '<button data-category="' + id + '" class="' + (category === id ? 'is-active' : '') + '" aria-pressed="' + String(category === id) + '">' + name + '</button>').join('') + '</div>' +
      groups.map((group) => '<section class="j-service-group"><div class="j-section-heading"><h2>' + group.title + '</h2><span>' + group.items.length + '가지 이야기</span></div><div class="j-service-grid">' + group.items.map((service) => serviceCard(service, group)).join('') + '</div></section>').join('') +
      '<div class="j-soft-note">' + thumbnail() + '<p>마음에 남는 운세는 보관함에.<br>궁금한 이야기는 나와 더 나눠봐.</p></div>', {active:'fortunes'});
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
    const year = optionsFrom(q).targetYear ?? service.featuredYear;
    return frame(state, '<section class="j-locked-hero"><span class="j-product-symbol" aria-hidden="true">' + iconFor(service.id) + '</span><p class="j-eyebrow">' + esc(profile.name) + '의 운세 이야기</p><h1>' + journeyServiceTitle(service, year) + '</h1><p class="j-subtitle">' + service.blurb + '</p></section><div class="j-product-options">' + (journeyServicePeriod(service.id) === 'birth' ? '<p class="j-muted">선택한 사주를 바탕으로 보는 운세야. 같은 사주라면 다시 구매하지 않아도 돼.</p>' : serviceOptions(service).annual ? '<label>살펴볼 연도<input type="text" inputmode="numeric" maxlength="4" value="' + esc(year) + '" data-target-year aria-label="살펴볼 연도"></label>' : '<label>살펴볼 날짜<input type="date" value="' + esc(q.get('date') || koreanToday()) + '" data-target-date aria-label="살펴볼 날짜"></label>') + (paired ? '<label>함께 볼 사람<select data-partner aria-label="함께 볼 사람"><option value="">상대 사주 선택</option>' + others.map((person) => '<option value="' + esc(person.id) + '"' + (q.get('partner') === person.id ? ' selected' : '') + '>' + esc(person.name) + '</option>').join('') + '</select></label>' + '<button class="j-text-button" data-go="' + esc(addPartnerRoute) + '">＋ 함께 볼 사주 등록하기</button>' : '') + '</div><section class="j-locked-topics" aria-label="구매 후 볼 수 있는 운세 항목">' + topics.map((topic,i) => '<div><span class="j-topic-number">0' + (i+1) + '</span><h2>' + topic + '</h2><span aria-label="구매 후 공개">🔒</span></div>').join('') + '</section><div class="j-paywall"><div class="j-lock-mark" aria-hidden="true">✦</div><h2>너의 이야기를 열어볼까?</h2><p>이 운세만 한 번 구매하면<br>보관함에서 언제든 다시 읽을 수 있어.</p><button class="j-primary j-wide" data-checkout="' + service.id + '">' + price + '원에 운세 열기 ' + arrow + '</button><small>월 정기결제 없이, 필요한 운세만 단품으로.</small></div>', {back:'fortunes',active:'fortunes',title:'나를 위한 운세'});
  }
  function checkoutScreen(state, q) {
    const service = findService(q.get('service')) || SERVICES[0];
    const profile = selectedProfile(state);
    const owned = ownedFor(service.id, optionsFrom(q));
    if (owned) return savedScreen(state, owned);
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">너를 위한 작은 선물</p><h1>이 이야기를<br>열어볼 준비가 됐어.</h1></div><div class="j-order-card"><span class="j-order-icon">' + iconFor(service.id) + '</span><div><small>운세 단품</small><h2>' + journeyServiceTitle(service, optionsFrom(q).targetYear) + '</h2><p>' + esc(profile.name) + (serviceOptions(service).annual ? '' : ' · ' + esc(journeyServicePeriod(service.id) === 'birth' ? '사주 기준 운세' : q.get('date') || koreanToday())) + '</p></div><strong>' + price + '원</strong></div><section class="j-panel"><h2>결제 수단</h2><div class="j-payment-methods"><label><input type="radio" name="payment" value="easy"' + (checkoutMethod === 'easy' ? ' checked' : '') + '>간편결제</label><label><input type="radio" name="payment" value="card"' + (checkoutMethod === 'card' ? ' checked' : '') + '>신용·체크카드</label></div></section><dl class="j-payment-total"><div><dt>운세 단품</dt><dd>' + price + '원</dd></div><div><dt>최종 결제 금액</dt><dd>' + price + '<small>원</small></dd></div></dl><ul class="j-purchase-notes"><li>구매한 운세는 보관함에 저장돼요.</li><li>같은 사주·같은 조회 기간의 운세는 다시 결제하지 않아요.</li><li>운아리와 이어지는 상담은 아리머니로 이용해요.</li></ul><p class="j-demo-payment">화면 체험용 결제입니다. 실제 금액은 청구되지 않아요.</p><button class="j-primary j-wide" data-pay-reading="' + service.id + '">' + price + '원 결제하고 열기 ' + arrow + '</button>', {back:serviceUrl(service,q),title:'운세 구매'});
  }
  function savedScreen(state, reading) {
    const chartReading = reading.serviceId === CHART_READING_SERVICE;
    const free = reading.price === 0;
    const { summary, sections } = reading.result.interpretation;
    const body = chartReading
      ? '<section class="j-daily-advice"><h2>선택한 사주에서 읽은 내용</h2><p>' + esc(summary) +
        '</p><small>사주 구성에 따른 체험용 예시 풀이</small></section><div class="j-chart-reading-sections">' +
        sections.map(({topic, text}) => '<section class="j-panel"><h2>' + esc(topic) + '</h2><p>' + esc(text) + '</p></section>').join('') + '</div>'
      : free
      ? '<section class="j-daily-advice"><h2>오늘의 한마디</h2><p>' + esc(summary) + '</p><small>사주 주제와 바이오리듬을 조합한 체험용 풀이</small></section>'
      : '<div class="j-saved-reading" data-reading-body></div>';
    const badge = chartReading ? '개인 사주 풀이' : free ? '무료 오늘 운세' : '✓ 구매한 운세';
    const context = chartReading ? birthText(reading.profileSnapshot.birth) : readingLabel(reading);
    return frame(state, '<div class="j-reading-head"><span class="j-owned-badge">' + badge + '</span><p class="j-eyebrow">' +
      esc(reading.profileName) + '의 이야기</p><h1>' + esc(reading.serviceName) + '</h1><p class="j-muted">' + esc(context) +
      ' · 보관함에 저장됐어요</p></div>' + body + '<section class="j-chat-invitation">' + thumbnail('', '이야기를 기다리는 운아리') +
      '<div><p class="j-eyebrow">읽고 나니 더 궁금하지?</p><h2>우리 조금 더<br>이야기해 볼까?</h2><p>이 풀이를 바탕으로 네 고민을 들려줘.</p></div>' +
      '<button class="j-primary j-wide" data-go="chat?id=' + encodeURIComponent(reading.id) + '">운아리와 상담 이어가기 ' + arrow +
      '</button><small>답변 1회 ' + money(CHAT_REPLY_COST) + '아리 · 현재 ' + money(state.balance) +
      '아리</small></section><button class="j-outline j-wide" data-go="library">보관함으로</button>', {
        back:chartReading ? 'chart' : 'fortunes', active:'library', title:chartReading ? '사주 풀이' : '운세 풀이',
      });
  }
  function readingLabel(reading) {
    if (reading.serviceId === CHART_READING_SERVICE) return '개인 사주 풀이';
    if (reading.targetYear) return '한 해의 흐름';
    return journeyServicePeriod(reading.serviceId) === 'birth' ? '사주 기준 운세' : reading.targetDate;
  }
  function libraryScreen(state) {
    const readings = store.listReadings();
    const cards = readings.map((reading) => {
      const chartReading = reading.serviceId === CHART_READING_SERVICE;
      const icon = iconFor(chartReading ? 'chart' : reading.serviceId);
      const access = chartReading ? '무료 풀이' : reading.price === 0 ? '무료 운세' : '구매 완료';
      return '<button class="j-library-card" data-go="reading?id=' + encodeURIComponent(reading.id) +
        '"><span class="j-library-icon" aria-hidden="true">' + icon + '</span><span><small>' + esc(reading.profileName) +
        ' · ' + esc(readingLabel(reading)) + '</small><h2>' + esc(reading.serviceName) + '</h2><em>' + access +
        ' · 언제든 다시 보기</em></span>' + arrow + '</button>';
    }).join('');
    return frame(state, '<div class="j-page-heading"><h1>운세 보관함</h1><p class="j-subtitle">저장된 운세와 사주 풀이는 언제든 다시 읽을 수 있어.</p></div>' +
      '<div class="j-library-count">보관한 풀이 <strong>' + readings.length + '</strong></div>' +
      (cards ? '<div class="j-library-list">' + cards + '</div>' : '<div class="j-empty">' + thumbnail() +
        '<h2>첫 이야기를 기다리고 있어.</h2><p>운세나 사주 풀이를 읽으면 여기에 모아둘게.</p><button class="j-primary" data-go="fortunes">운세 둘러보기</button></div>'),
      {active:'library'});
  }
  function walletScreen(state, q) {
    const returnId = q.get('reading');
    const transactions = (state.transactions || []).filter((item) => item.currency === 'ARI');
    return frame(state, '<div class="j-page-heading"><p class="j-eyebrow">대화를 이어주는 작은 마음</p><h1>아리머니</h1><p class="j-subtitle">읽은 운세를 바탕으로<br>운아리와 마음 편히 이야기해.</p></div><section class="j-wallet-card"><span>사용할 수 있는 아리머니</span><strong>' + money(state.balance) + '<small>아리</small></strong><div><span>상담 답변 1회</span><b>' + money(CHAT_REPLY_COST) + '아리</b></div></section>' + (returnId && state.balance < CHAT_REPLY_COST ? '<p class="j-balance-warning" role="status">이야기를 이어가려면 아리머니가 필요해.<br>충전한 뒤 쓰던 대화로 바로 돌아갈게.</p>' : '') + '<section class="j-charge-section"><h2>얼마나 채워둘까?</h2><div class="j-charge-options">' + ARI_PACKAGES.map((amount,index) => '<button class="' + (chosenPackage === amount ? 'is-selected' : '') + '" data-package="' + amount + '" aria-pressed="' + String(chosenPackage === amount) + '">' + (index === 1 ? '<em>가볍게 시작하기</em>' : '') + '<strong>' + money(amount) + '<small>아리</small></strong><span>' + money(amount) + '원</span></button>').join('') + '</div><button class="j-primary j-wide" data-topup="' + chosenPackage + '">' + money(chosenPackage) + '원 결제하고 충전하기 ' + arrow + '</button><p class="j-demo-payment">체험용 충전으로 실제 금액은 청구되지 않아요.<br>답변 1회 100아리(예시 1,000토큰)는 임시 화면 기준입니다.</p></section><section class="j-history"><h2>충전·사용 내역</h2>' + (transactions.length ? '<ul>' + transactions.map((item) => { const amount = item.amount ?? (item.type === 'topup' ? item.ari : -Number(item.cost || 0)); const positive = Number(amount) > 0; return '<li><span><strong>' + esc(item.label || item.description || (positive ? '아리머니 충전' : '운아리 상담')) + '</strong><small>' + transactionDate(item.createdAt || item.at) + '</small></span><b class="' + (positive ? 'is-credit' : '') + '">' + (positive ? '+' : '−') + money(Math.abs(Number(amount))) + '아리</b></li>'; }).join('') + '</ul>' : '<p class="j-muted">충전하거나 사용한 내역이 여기에 남아요.</p>') + '</section>', {back:returnId ? 'chat?id=' + encodeURIComponent(returnId) : undefined,active:'wallet',title:returnId ? '아리머니 충전' : ''});
  }
  function completeScreen(state, q, charged) {
    const reading = q.get('id') ? store.getReading(q.get('id')) : null;
    const returnId = q.get('reading');
    const receipt = charged && state.transactions.find((item) => item.id === q.get('receipt') && item.type === 'topup' && item.currency === 'ARI');
    if ((!charged && !reading?.price) || (charged && !receipt)) throw new Error('완료된 구매·충전 내역을 찾지 못했어. 보관함이나 아리머니에서 다시 확인해 줘.');
    return frame(state, '<section class="j-complete"><div class="j-complete-mark">✓</div>' + thumbnail('j-complete-mascot') + '<p class="j-eyebrow">' + (charged ? '이야기할 준비 완료' : '너의 이야기를 준비했어') + '</p><h1>' + (charged ? '아리머니가<br>채워졌어!' : '마음에 닿는 이야기를<br>천천히 읽어봐.') + '</h1><p class="j-subtitle">' + (charged ? '이제 궁금했던 이야기를 나눠보자.' : '구매한 운세는 보관함에 잘 넣어뒀어.<br>보고 싶을 때 언제든 다시 찾아와.') + '</p><div class="j-complete-summary"><span>' + (charged ? '현재 아리머니' : esc(reading?.serviceName || '운세 구매')) + '</span><strong>' + (charged ? money(state.balance) + '아리' : price + '원') + '</strong></div><button class="j-primary j-wide" data-go="' + (charged ? returnId ? 'chat?id=' + encodeURIComponent(returnId) : 'wallet' : 'reading?id=' + encodeURIComponent(reading?.id || '')) + '">' + (charged ? returnId ? '대화 이어가기' : '아리머니 확인하기' : '내 운세 읽기') + ' ' + arrow + '</button><button class="j-text-button" data-go="' + (charged ? 'library' : 'library') + '">운세 보관함으로</button><p class="j-fine">실제 결제가 발생하지 않는 화면 체험입니다.</p></section>', {title:charged ? '충전 완료' : '구매 완료'});
  }
  function chatScreen(state, reading) {
    const messages = reading.messages || [];
    const available = state.balance >= CHAT_REPLY_COST;
    return frame(state, '<section class="j-chat-context"><span class="j-chat-avatar">' + thumbnail('', '운아리') + '</span><div><strong>운아리</strong><small>' + esc(reading.profileName) + ' · ' + esc(reading.serviceName) + '</small></div><button data-go="reading?id=' + encodeURIComponent(reading.id) + '">' + (reading.serviceId === CHART_READING_SERVICE ? '사주 풀이 보기' : '운세 보기') + ' ↗</button></section><div class="j-chat-messages" aria-live="polite"><div class="j-message j-message-assistant"><p>풀이를 읽고 어떤 생각이 들었어?<br>궁금한 부분이나 지금의 고민을 편하게 들려줘.</p><small>운아리</small></div>' + messages.map((message) => '<div class="j-message j-message-' + (message.role === 'user' ? 'user' : 'assistant') + '"><p>' + esc(message.text ?? message.content ?? '') + '</p>' + (message.role !== 'user' ? '<small>운아리' + (message.cost ? ' · ' + money(message.cost) + '아리 사용 · ' + money(message.tokens) + '토큰' : '') + '</small>' : '') + '</div>').join('') + '<div class="j-thinking" hidden>운아리가 네 이야기를 듣고 있어<span>···</span></div></div>' + (!messages.length ? '<div class="j-question-chips"><button data-question="이 내용을 생활에 어떻게 적용하면 좋을까?">생활에 어떻게 적용할까?</button><button data-question="가장 먼저 해볼 수 있는 작은 일은 뭘까?">가장 먼저 해볼 일은?</button></div>' : '') + '<div class="j-chat-compose"><div class="j-chat-cost"><span>잔액 <strong>' + money(state.balance) + '아리</strong></span><button data-go="wallet?reading=' + encodeURIComponent(reading.id) + '">충전하기 ＋</button></div>' + (!available ? '<div class="j-chat-empty-balance"><p>조금 더 이야기하려면 아리머니가 필요해.</p><button class="j-primary j-wide" data-go="wallet?reading=' + encodeURIComponent(reading.id) + '">충전하고 대화 이어가기</button></div>' : '') + '<form class="j-chat-form" data-chat-form data-reading="' + esc(reading.id) + '"><label class="j-sr-only" for="journey-message">운아리에게 보낼 이야기</label><textarea id="journey-message" rows="2" maxlength="1000" placeholder="운아리에게 고민을 들려줘…">' + esc(drafts.get(reading.id) || '') + '</textarea><button type="submit" aria-label="이야기 보내기, ' + CHAT_REPLY_COST + '아리">보내기 <small>' + CHAT_REPLY_COST + '아리</small></button></form><p class="j-fine">답변 1회 ' + CHAT_REPLY_COST + '아리 차감 · 현재 답변은 체험용 예시입니다.</p></div>', {back:'reading?id=' + encodeURIComponent(reading.id),title:'운아리와 이야기',className:'j-app-chat'});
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
    if (!['intro','signup','login','birth','profiles','chart','fortunes','about-me','fortune','checkout','reading','library','wallet','complete','charged','chat'].includes(screen)) screen = state.authenticated ? 'fortunes' : 'intro';
    if (screen !== 'profiles') profileChoice = undefined;
    let html;
    let owned;
    try {
      if (screen === 'fortune' || screen === 'checkout') {
        const service = findService(q.get('service')) || SERVICES[0];
        if (service.id === 'daily') {
          const reading = store.purchaseReading('daily');
          go('reading?id=' + encodeURIComponent(reading.id),true);
          return;
        }
        if (SELF_SERVICES.includes(service)) { go('about-me',true); return; }
      }
      if (screen === 'intro') html = intro(state);
      else if (screen === 'signup' || screen === 'login') html = authScreen(state, screen === 'signup');
      else if (screen === 'birth') html = birthScreen(state,q);
      else if (screen === 'profiles') html = profilesScreen(state,q);
      else if (screen === 'chart') html = chartScreen(state,q);
      else if (screen === 'fortunes') html = fortunesScreen(state);
      else if (screen === 'about-me') html = aboutMeScreen(state);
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
      const rhythmChart = container.querySelector('[data-rhythm-birth]');
      if (rhythmChart) drawBiorhythm(rhythmChart);
      if (screen === 'birth') {
        const restarting = state.requiresBirthRegistration || !state.profiles.length;
        const profile = restarting ? undefined : state.profiles.find((item) => item.id === q.get('id'));
        const previousSelf = state.profiles.find((item) => item.relation === 'self');
        birthForm = createJourneyBirthForm({ document, profile:profile || null, showName:true, submitLabel:profile ? '사주 수정하기' : restarting ? '입력 완료 · 내 운세 만나기' : '사주 등록하기',
          onSubmit(value) {
            const saved = store.saveProfile(restarting && value.relation === 'self' && previousSelf ? { ...value, id:previousSelf.id } : value);
            if (q.get('from') === 'pair' && state.profiles.some((item) => item.id === q.get('base'))) {
              store.selectProfile(q.get('base'));
              const params=new URLSearchParams({service:q.get('service') || 'ourgrowthluck',partner:saved.id});
              for (const key of ['date','year']) if(q.get(key)) params.set(key,q.get(key));
              go('fortune?' + params.toString());
            } else { store.selectProfile(saved.id); go(restarting ? 'fortunes' : profileDestination(q)); }
          },
          onCancel:() => { if(restarting) endSession(); else go(profilesPath(q)); } });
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
      if (button.dataset.select) {
        profileChoice = button.dataset.select;
        for (const choice of container.querySelectorAll('[data-select]')) {
          const isSelected = choice === button;
          choice.setAttribute('aria-pressed', String(isSelected));
          choice.closest('.j-profile-card').classList.toggle('is-selected', isSelected);
          choice.querySelector('.j-profile-radio').textContent = isSelected ? '✓' : '';
        }
        return;
      }
      if (button.dataset.continueProfile !== undefined) {
        const state = store.read();
        const current = state.profiles.find(({id}) => id === profileChoice) || selectedProfile(state);
        if (!current) throw new Error('함께 볼 사주를 선택해 줘.');
        store.selectProfile(current.id);
        go(profileDestination(route().q));
        return;
      }
      if (button.dataset.category) { category=button.dataset.category; render(); return; }
      if (button.dataset.chartFocus) {
        const reading = store.openChartReading(button.dataset.chartFocus, button.dataset.chartProfile);
        go('reading?id=' + encodeURIComponent(reading.id));
        return;
      }
      if (button.dataset.checkout) { const service=findService(button.dataset.checkout); const options=purchaseOptions(service); go('checkout?' + queryFor(service,options)); return; }
      if (button.dataset.payReading) { const service=findService(button.dataset.payReading); button.disabled=true; const reading=store.purchaseReading(service.id,optionsFrom(route().q)); go((reading.price ? 'complete' : 'reading') + '?id=' + encodeURIComponent(reading.id)); return; }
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
