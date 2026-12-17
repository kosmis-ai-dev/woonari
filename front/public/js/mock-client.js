/** CR-048 / T-079: Frontend-only sample adapter. No API, database, OAuth or AI requests are made. */
import { AuthApiError, LOGIN_PROVIDERS } from "./auth-api.js";
import { readMemberBirth } from "./birth-input.js";
import { readRelatedProfile } from "./member-form.js";
import { findService, serviceOptions } from "./services.js";

export const MOCK_STORAGE_KEY = "woonari:mock:v1";
const USER_ID = "mock-woonari-member";
const MOCK_CSRF = "0".repeat(64); // A public placeholder, never an authentication credential.
const clone = (value) => JSON.parse(JSON.stringify(value));
const pad = (value) => String(value).padStart(2, "0");
const birthExample = (changes = {}) => ({ year: 1990, month: 5, day: 17, hour: 14, minute: 30,
  calendar: "solar", gender: "female", leap_month: false, ...changes });
export function sampleBirth() { return birthExample(); }
const defaultProfiles = () => [
  { id: "10000000-0000-4000-8000-000000000001", relation_text: "가족", alias: "샘플 달빛",
    birth: birthExample({ year: 1988, month: 10, day: 3, hour: 9, minute: 10, gender: "male" }), created_at: 1, updated_at: 1 },
  { id: "10000000-0000-4000-8000-000000000002", relation_text: "친구", alias: "샘플 별빛",
    birth: birthExample({ year: 1992, month: 2, day: 22, hour: 18, minute: 0 }), created_at: 1, updated_at: 1 },
];
const seed = ({ registered = true, authenticated = true, revision = 1 } = {}) => ({
  version: 1, authenticated, revision, provider: "naver", birth: registered ? birthExample() : null,
  profiles: registered ? defaultProfiles() : [], nextId: 3, updated_at: 1,
});
let memoryState = seed();
const storageStates = new WeakMap();
const brokenStorage = new WeakSet();

function defaultStorage() {
  try { return globalThis.sessionStorage; } catch { return undefined; }
}
function abort(signal) {
  if (signal?.aborted) throw new DOMException("화면 확인을 닫았습니다.", "AbortError");
}
function wait(ms, signal) {
  abort(signal);
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cancelled = () => { clearTimeout(timer); reject(new DOMException("화면 확인을 닫았습니다.", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", cancelled); resolve(); }, ms);
    signal?.addEventListener("abort", cancelled, { once: true });
  });
}
function unknownService() { return new AuthApiError("선택한 운세를 다시 확인해 주세요.", "unknown_service"); }
function serviceFor(service) {
  const selected = findService(service?.id);
  if (!selected || selected.path !== service.path) throw unknownService();
  return selected;
}
function validateState(value) {
  if (value?.version !== 1 || typeof value.authenticated !== "boolean" || !Number.isSafeInteger(value.revision)
    || value.revision < 1 || !Number.isSafeInteger(value.nextId) || value.nextId < 3
    || !Array.isArray(value.profiles)) return null;
  try {
    const birth = value.birth === null ? null : readMemberBirth(value.birth);
    const profiles = value.profiles.map((record) => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record?.id)) throw new Error("invalid sample profile");
      return { id: record.id, ...readRelatedProfile({ ...record.birth, relation_text: record.relation_text, alias: record.alias }),
        created_at: Number.isSafeInteger(record.created_at) ? record.created_at : 1,
        updated_at: Number.isSafeInteger(record.updated_at) ? record.updated_at : 1 };
    });
    if (new Set(profiles.map(({ id }) => id)).size !== profiles.length) return null;
    return { ...value, birth, profiles, updated_at: Number.isSafeInteger(value.updated_at) ? value.updated_at : 1, provider: LOGIN_PROVIDERS.some(({ provider }) => provider === value.provider) ? value.provider : "naver" };
  } catch { return null; }
}

/** Sample chart data varies for layout review; it does not calculate a real birth chart. */
export function mockSaju(input) {
  const birth = readMemberBirth(input);
  const variants = [
    { pairs: [["庚午", "경오"], ["辛巳", "신사"], ["壬午", "임오"], ["丁未", "정미"]], master: "壬", elements: { 목: 1, 화: 3, 토: 1, 금: 2, 수: 1 } },
    { pairs: [["戊辰", "무진"], ["壬戌", "임술"], ["乙酉", "을유"], ["辛巳", "신사"]], master: "乙", elements: { 목: 2, 화: 1, 토: 2, 금: 2, 수: 1 } },
    { pairs: [["壬申", "임신"], ["壬寅", "임인"], ["戊辰", "무진"], ["辛酉", "신유"]], master: "戊", elements: { 목: 1, 화: 0, 토: 2, 금: 3, 수: 2 } },
  ];
  const sample = variants[(birth.year + birth.month + birth.day) % variants.length];
  return {
    solar_birth: `${birth.year}-${pad(birth.month)}-${pad(birth.day)}T${pad(birth.hour)}:${pad(birth.minute)}:00+09:00`,
    lunar_birth: { year: birth.year, month: birth.month === 1 ? 12 : birth.month - 1,
      day: Math.min(30, birth.day + 2), leap_month: birth.calendar === "lunar" && birth.leap_month },
    pillars: Object.fromEntries(["year", "month", "day", "hour"].map((key, index) => [key,
      { hanja: sample.pairs[index][0], hangul: sample.pairs[index][1] }])),
    day_master: sample.master, elements: { ...sample.elements }, mock: true,
  };
}

const DAY_MS = 86400000;
const RHYTHM_CYCLES = { physical: 23, emotional: 28, intellectual: 33 };

function daysSinceBirth(solarBirth, target) {
  // Use the mock chart's sample solar date, including for lunar inputs.
  return (Date.parse(`${target}T00:00:00Z`) - Date.parse(`${solarBirth.slice(0, 10)}T00:00:00Z`)) / DAY_MS;
}

function mockRhythms(elapsed) {
  return Object.fromEntries(Object.entries(RHYTHM_CYCLES).map(([key, cycle]) => {
    const phase = ((elapsed % cycle) + cycle) % cycle;
    const value = Math.round(Math.sin(phase / cycle * 2 * Math.PI) * 100);
    return [key, { value, stage: phase === 0 || phase === Math.ceil(cycle / 2) ? "turn" : phase < cycle / 2 ? "high" : "low" }];
  }));
}

export function mockBiorhythmTimeline(solarBirth, target) {
  const elapsed = daysSinceBirth(solarBirth, target);
  return Array.from({ length: 15 }, (_, index) => mockRhythms(elapsed + index - 7));
}

const DAILY_ADVICE = [
  { topic: "일과 배움", rhythm: "intellectual", high: "미뤄둔 일 하나를 골라 집중해 보세요. 여유가 생기면 다음 단계까지 이어가도 좋아요.",
    turn: "시작하기 전에 할 일을 짧게 적어보고 첫 순서를 정해 보세요.", low: "미뤄둔 일을 작은 단계로 나눠 보세요. 오늘은 첫 단계만 마쳐도 충분해요." },
  { topic: "돈과 소비", rhythm: "intellectual", high: "이번 주 지출을 살펴보고, 줄여도 괜찮은 항목 하나를 골라보세요.",
    turn: "장바구니에 담아둔 물건이 언제 필요한지 먼저 적어보세요.", low: "지출을 한꺼번에 정리하려 애쓰지 말고, 오늘 쓴 금액 한 가지만 기록해 보세요." },
  { topic: "사람과 마음", rhythm: "emotional", high: "떠오르는 사람에게 먼저 안부를 건네고, 하고 싶었던 이야기를 천천히 나눠보세요.",
    turn: "대답을 서두르지 않고 상대의 말을 끝까지 듣는 것부터 시작해 보세요.", low: "긴 대화가 부담스럽다면 짧은 안부 한마디로 마음을 전해보세요." },
  { topic: "생활과 움직임", rhythm: "physical", high: "미루던 가벼운 정리나 산책을 일정에 하나 넣어보세요.",
    turn: "하루 일정을 살펴보고 일과 일 사이에 여유를 남겨보세요.", low: "서둘러 다 끝내기보다 오늘 할 수 있는 작은 움직임 한 가지를 골라보세요." },
];

const SAMPLE_SYMBOLS_BY_MONTH = {
  flowerluck: [
    ["동백", "꾸준한 마음"], ["제비꽃", "소박한 다정함"], ["수선화", "새로운 시작"],
    ["데이지", "작은 기쁨"], ["은방울꽃", "조용한 배려"], ["장미", "솔직한 표현"],
    ["수국", "서로 다른 마음"], ["해바라기", "한결같은 관심"], ["과꽃", "다정한 안부"],
    ["코스모스", "여유로운 태도"], ["국화", "차분한 인내"], ["포인세티아", "나누는 온기"],
  ],
  jewelryluck: [
    ["가넷", "꾸준함"], ["자수정", "마음의 균형"], ["아쿠아마린", "새로운 시선"],
    ["다이아몬드", "분명한 기준"], ["에메랄드", "차분한 성찰"], ["진주", "부드러운 태도"],
    ["루비", "용기"], ["페리도트", "가벼운 시작"], ["사파이어", "깊은 신뢰"],
    ["오팔", "열린 마음"], ["토파즈", "따뜻한 관심"], ["터키석", "편안한 대화"],
  ],
};
const SAMPLE_LIVES = [
  ["이야기를 모으는 기록가", "작은 마을을 오가며 사람들의 이야기를 기록하는 모습"],
  ["길을 안내하는 여행자", "낯선 길에서 길을 잃은 사람에게 방향을 알려주는 모습"],
  ["손으로 물건을 만드는 장인", "손에 익은 도구로 오래 쓸 물건을 만드는 모습"],
  ["작은 정원을 가꾸는 정원사", "계절마다 다른 꽃을 돌보고 씨앗을 이웃에게 나누는 모습"],
];

function mockDailyAdvice(chart, target, rhythms) {
  const day = Date.parse(`${target}T00:00:00Z`) / DAY_MS;
  const index = (day + chart.day_master.charCodeAt(0)) % DAILY_ADVICE.length;
  const theme = DAILY_ADVICE[(index + DAILY_ADVICE.length) % DAILY_ADVICE.length];
  const advice = theme[rhythms[theme.rhythm].stage];
  return { summary: `오늘은 ${theme.topic}에 눈을 돌려봐요. ${advice}`, sections: [[theme.topic, advice]] };
}

const READING_TOPICS = {
  yearly: { summary: "올해는 내 생활에 맞는 속도를 찾고, 오래 이어갈 습관을 만드는 모습을 살펴봐요.", sections: [
    ["한 해의 큰 흐름", "상반기에는 지금 하고 있는 일을 정리하고, 하반기에는 잘 맞았던 방식을 조금씩 넓혀보는 계획을 세워보세요. 변화의 크기보다 꾸준히 이어갈 수 있는지가 더 중요해요."],
    ["일과 목표", "막연히 더 잘하려고 애쓰기보다 맡을 일의 범위를 분명히 정해보세요. 한 달에 한 번 진행 상황을 돌아보면 나에게 맞는 목표를 찾기 쉬워져요."],
    ["돈과 생활", "고정 지출과 가끔 생기는 지출을 나누어 적어보세요. 새로운 약속이나 계약을 앞두고 있다면 금액뿐 아니라 취소 조건과 유지 비용도 확인해 보세요."],
    ["사랑과 관계", "가까운 사이일수록 바라는 점을 구체적으로 말해보세요. 서로 편한 연락 방식과 함께 보낼 시간을 이야기하는 것부터 시작할 수 있어요."],
    ["몸과 마음", "바쁜 시기에도 잠과 식사 시간을 지키는 작은 기준을 만들어 보세요. 쉬는 시간을 미리 일정에 넣어두면 무리한 계획을 줄이는 데 도움이 돼요."],
    ["변화를 앞두고", "이동이나 새로운 도전을 생각한다면 필요한 정보와 준비 기간을 확인해 보세요. 한 번에 모두 바꾸기보다 되돌릴 수 있는 작은 시도부터 살펴보는 방법도 있어요."],
    ["올해의 작은 실천", "매주 나를 편안하게 했던 일 한 가지를 기록해 보세요. 기록이 쌓이면 계속하고 싶은 일과 줄이고 싶은 일을 스스로 더 분명하게 고를 수 있어요."],
  ] },
  lifetime: { summary: "내가 오래 소중히 여기고 싶은 것들을 돌아보는 이야기예요.", sections: [
    ["나의 길을 알아가기", "선택의 기준은 경험을 쌓으며 달라질 수 있어요. 예전에 잘 맞았던 방식만 고집하기보다 지금 내 생활과 마음에 맞는지 가끔 돌아보세요."],
    ["오래 이어갈 관계", "서로의 속도와 생활을 존중하는 약속을 만들어 보세요. 매번 큰 도움을 주려 하기보다 꾸준히 안부를 나눌 수 있는 관계도 든든한 힘이 돼요."],
    ["생활의 바탕", "일과 쉼, 소비와 저축처럼 서로 다른 필요를 함께 살펴보세요. 한쪽으로 무리하지 않는 나만의 기준을 적어두면 선택할 때 도움이 될 수 있어요."],
  ] },
  wealth: { summary: "큰 결정보다 일상의 지출을 살펴보며 나에게 맞는 돈 관리 습관을 찾아봐요.", sections: [
    ["돈이 머무는 습관", "한 달 동안 반복되는 작은 결제를 확인해 보세요. 자주 쓰는 것과 거의 쓰지 않는 것을 구분하면 생활에 필요한 예산을 더 쉽게 정할 수 있어요."],
    ["소비를 결정할 때", "갖고 싶은 이유와 실제로 쓸 장면을 구체적으로 떠올려 보세요. 가격만 비교하기보다 관리 비용과 사용할 기간도 함께 살펴보면 좋아요."],
    ["앞으로의 준비", "예상하지 못한 지출에 대비할 여유를 조금씩 마련해 보세요. 복잡한 선택을 서두르기보다 이해할 수 있는 범위에서 계획을 세워보는 시간을 가져보세요."],
  ] },
  studentluck: { summary: "배움의 양보다 나에게 맞는 공부 리듬을 찾는 모습을 살펴봐요.", sections: [
    ["집중을 시작하는 방법", "오늘 배울 내용에서 궁금한 질문을 하나 적어보세요. 모든 내용을 한 번에 외우려 하기보다 이해한 부분을 내 말로 짧게 설명해 보는 방법도 좋아요."],
    ["공부의 리듬", "짧게 집중하는 시간과 쉬는 시간을 번갈아 배치해 보세요. 잘 풀리지 않는 부분은 표시해 두었다가 선생님이나 친구에게 구체적으로 물어볼 수 있어요."],
    ["함께 배우는 시간", "서로 아는 내용을 나누되 공부 속도를 비교하지 않아도 괜찮아요. 어제보다 조금 더 이해한 부분을 찾아 스스로의 변화를 확인해 보세요."],
  ] },
  meetluck: { summary: "새로운 만남에서 편안한 대화를 만들어가는 모습을 떠올려봐요.", sections: [
    ["첫 대화를 열 때", "멋진 말을 준비하기보다 최근 즐겁게 했던 일을 가볍게 나눠보세요. 상대에게도 부담 없이 답할 수 있는 질문을 건네면 대화가 이어지기 쉬워요."],
    ["서로를 알아가는 속도", "처음부터 마음을 단정하지 말고 함께 있을 때 편안한지 살펴보세요. 약속의 장소와 시간도 서로의 상황을 존중하며 정해보면 좋아요."],
    ["만남 뒤의 한마디", "함께한 시간 중 좋았던 장면을 짧게 전해보세요. 답을 재촉하기보다 서로에게 생각할 여유를 주는 태도도 관계를 편하게 만들어요."],
  ] },
  sweetluck: { summary: "오래가는 애정은 일상의 작은 배려를 함께 쌓는 데서 시작해요.", sections: [
    ["내가 편안한 사랑", "어떤 순간에 존중받는다고 느끼는지 떠올려 보세요. 함께 보내는 시간, 표현하는 말, 각자의 휴식처럼 나에게 중요한 것을 천천히 이야기해도 좋아요."],
    ["다름을 만났을 때", "생활 방식이 다를 때 누가 옳은지부터 따지기보다 서로 불편한 지점을 구체적으로 나눠보세요. 둘 다 지킬 수 있는 작은 약속을 찾는 것이 출발점이 될 수 있어요."],
    ["오래 나눌 마음", "고마웠던 일을 당연하게 넘기지 않고 말로 전해보세요. 특별한 날이 아니어도 함께 즐길 수 있는 소소한 시간을 만들어 보는 건 어떨까요."],
  ] },
  love: { summary: "내 마음을 알아차리고 상대에게 편안하게 표현하는 연습을 해봐요.", sections: [
    ["지금 내 마음", "상대의 반응을 짐작하기 전에 내가 바라는 것이 무엇인지 적어보세요. 대화가 필요한지, 함께 쉬고 싶은지 알아차리는 것만으로도 마음이 정리될 수 있어요."],
    ["마음을 전하는 말", "서운했던 상황과 바라는 행동을 나누어 말해보세요. 언제나 그렇다는 표현보다 한 장면을 구체적으로 설명하면 서로 이해하는 데 도움이 돼요."],
    ["나를 돌보는 시간", "관계에 마음을 쓰면서도 나만의 일정과 취미를 지켜보세요. 혼자 편안하게 보내는 시간이 함께하는 시간에도 여유를 더해줄 수 있어요."],
  ] },
  ddiluck: { summary: "여러 성향의 사람들과 어울리는 장면을 가볍게 살펴보는 예시예요.", sections: [
    ["비슷해서 편한 사이", "서로 좋아하는 것이 비슷하면 대화가 쉽게 시작될 수 있어요. 익숙한 이야기에서 한 걸음 더 나아가 각자 새로 해보고 싶은 것도 물어보세요."],
    ["달라서 배우는 사이", "일을 시작하는 속도나 결정을 내리는 방식이 다를 수 있어요. 다른 점을 고치려 하기보다 역할과 약속을 분명히 나누어 보세요."],
    ["관계를 이어가는 기준", "띠에 관한 이야기는 가볍게 참고하고 실제로 나누는 말과 행동을 살펴보세요. 서로의 경계를 존중하는지가 편안한 관계를 만드는 데 더 큰 도움이 돼요."],
  ] },
  ourgrowthluck: { summary: "두 사람이 서로의 일상과 목표를 응원하는 방법을 살펴봐요.", sections: [
    ["서로에게 힘이 되는 장면", "한 사람은 새로운 생각을 꺼내고 다른 사람은 실행 순서를 정하는 식으로 각자의 편한 역할을 이야기해 보세요. 매번 같은 역할을 맡아야 하는 것은 아니에요."],
    ["다른 속도를 맞추기", "대화를 바로 끝내고 싶은 때와 생각할 시간이 필요한 때가 다를 수 있어요. 다시 이야기할 시간을 정해두면 기다리는 마음도 한결 편해질 수 있어요."],
    ["함께 만드는 작은 목표", "이번 주에 함께 해보고 싶은 일 하나를 골라보세요. 결과를 평가하기보다 어떤 점이 즐겁고 어려웠는지 나누는 시간이 다음 시도에 도움이 돼요."],
  ] },
  humanorganizationmanagement: { summary: "사람들 사이에서 내 속도를 지키며 편안하게 어울리는 방법을 살펴봐요.", sections: [
    ["대화의 시작", "상대의 말을 바로 해결해 주려 하기보다 어떤 도움이 필요한지 먼저 물어보세요. 들어주기만 바라는 때도 있다는 점을 기억하면 부담을 줄일 수 있어요."],
    ["함께 일할 때", "맡은 일과 마감 시간을 말로 확인하고 짧게 기록해 보세요. 서로 다르게 이해한 부분을 일찍 발견하면 불필요한 오해를 줄이는 데 도움이 돼요."],
    ["나의 경계 지키기", "어려운 부탁에는 가능한 범위와 대안을 구체적으로 말해보세요. 모든 요청을 받아들이지 않아도 서로를 존중하는 관계를 이어갈 수 있어요."],
  ] },
  flowerluck: { sections: [
    ["일상에서 피어나는 모습", "크게 드러내지 않았던 배려나 꾸준히 해온 일을 한 가지 찾아보세요. 작아 보이는 행동도 주변 사람에게는 따뜻하게 기억될 수 있어요."],
    ["오늘의 작은 선물", "책상 위에 초록 식물을 두거나 산책길의 꽃을 잠깐 바라보세요. 잠시 시선을 돌리는 시간이 분주한 하루에 여백을 만들어줄 수 있어요."],
  ] },
  jewelryluck: { sections: [
    ["내가 지키고 싶은 가치", "최근 마음이 편안했던 선택을 떠올려 보세요. 다른 사람의 기준보다 나에게 중요한 것이 무엇인지 적어두면 다음 선택을 할 때 도움이 될 수 있어요."],
    ["빛나는 일상 만들기", "좋아하는 색의 소품을 가까이 두거나 오래 아끼던 물건을 정리해 보세요. 새로운 것을 더하기보다 이미 가진 것의 의미를 다시 발견하는 방법도 있어요."],
  ] },
  preluck: { sections: [
    ["이야기에서 찾는 나", "누군가의 말을 들으며 기억에 오래 남았던 순간이 있나요. 어떤 장면에 마음이 머무는지 생각해 보면 지금 내가 소중히 여기는 것을 발견할 수 있어요."],
    ["오늘로 이어지는 선택", "기억하고 싶은 하루의 장면을 한 줄로 적어보세요. 거창한 결론을 내리지 않아도 내가 보낸 시간을 천천히 알아가는 즐거움이 생길 수 있어요."],
  ] },
  biorhythm: { summary: "몸과 마음의 상태를 돌아보며 오늘의 속도를 조절해 보는 예시예요.", sections: [
    ["몸의 리듬", "잠과 식사, 움직인 시간을 가볍게 돌아보세요. 피곤한 날에는 해야 할 일의 크기를 줄이고 중간에 잠깐 움직이거나 쉬는 시간을 마련해도 좋아요."],
    ["마음의 리듬", "기분을 좋다 나쁘다로만 나누기보다 지금 느끼는 감정에 이름을 붙여보세요. 조용한 음악이나 짧은 산책처럼 나에게 편한 방법을 골라보세요."],
    ["생각의 리듬", "집중이 필요한 일은 가능한 시간대로 옮겨보고 단순한 일과 번갈아 해보세요. 예시 수치는 화면 표현을 위한 값이며 실제 몸 상태를 측정하지 않아요."],
  ] },
};

export function mockFortune(service, payload) {
  const selected = serviceFor(service);
  const birth = readMemberBirth(payload?.birth);
  const paired = serviceOptions(selected).requiresPartner;
  const partner = paired ? readMemberBirth(payload?.partner) : null;
  const target = typeof payload.target_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.target_date)
    && Number.isFinite(Date.parse(payload.target_date)) ? payload.target_date : "2026-12-10";
  const chart = mockSaju(birth);
  const rhythms = ["daily", "biorhythm"].includes(selected.id)
    ? mockRhythms(daysSinceBirth(chart.solar_birth, target)) : null;
  const baseTopic = READING_TOPICS[selected.id];
  const symbol = SAMPLE_SYMBOLS_BY_MONTH[selected.id]?.[birth.month - 1];
  let topic = baseTopic;
  if (selected.id === "daily") topic = mockDailyAdvice(chart, target, rhythms);
  else if (symbol) {
    const [name, meaning] = symbol;
    const summary = `${name}에 담긴 ‘${meaning}’을 떠올려 봐요.`;
    topic = { summary, sections: [["나를 돌아보는 상징", `${name}의 상징에서 오늘 소중히 여기고 싶은 마음을 떠올려 보세요.`], ...baseTopic.sections] };
  } else if (selected.id === "preluck") {
    const [name, scene] = SAMPLE_LIVES[(birth.year + birth.month * 31 + birth.day) % SAMPLE_LIVES.length];
    topic = { summary: `이번 이야기는 ‘${name}’의 하루예요.`, sections: [["상상 속의 한 장면", `${scene}을 떠올려 보세요.`], ...baseTopic.sections] };
  }
  const sections = topic.sections.map(([topic, text], index) => ({ id: `${selected.id}_${index + 1}`, topic, text }));
  const summary = topic.summary;
  const practical_advice = ["오늘 해보고 싶은 일을 한 가지 골라 짧게 적어보세요.", "내 상황에 맞지 않는 이야기는 가볍게 넘겨도 괜찮아요."];
  const encouragement = { message: "모든 일을 한 번에 잘 해내지 않아도 괜찮아요. 지금까지 해온 작은 노력도 충분히 소중해요.",
    alternative: "마음이 바쁘다면 오늘 해야 할 일에서 한 가지만 남기고 잠깐 쉬어가 보세요." };
  const annual = serviceOptions(selected).annual;
  const calculations = [];
  if (selected.id === "flowerluck") calculations.push({ topic: "탄생화 예시", values: { flower_name: symbol[0], fw_word: symbol[1] } });
  if (selected.id === "jewelryluck") calculations.push({ topic: "탄생석 예시", values: { stone_name: symbol[0], meaning: symbol[1] } });
  if (selected.id === "biorhythm") calculations.push({ topic: "리듬 수치 예시", values: Object.fromEntries(
    Object.entries(rhythms).map(([key, rhythm]) => [key, rhythm.value])) });
  if (selected.id === "ddiluck") calculations.push({ topic: "띠별 관계 예시", values: { ordered_zodiac_relations: [
    { zodiac: "쥐띠", relation: "서로의 생각을 차분히 나눠봐요" }, { zodiac: "소띠", relation: "약속을 구체적으로 정해봐요" },
    { zodiac: "호랑이띠", relation: "각자의 속도를 존중해요" }, { zodiac: "토끼띠", relation: "편안한 일상을 함께해요" },
    { zodiac: "용띠", relation: "새로운 관심사를 나눠봐요" }, { zodiac: "뱀띠", relation: "생각할 여유를 기다려줘요" },
    { zodiac: "말띠", relation: "함께 움직이는 시간을 만들어봐요" }, { zodiac: "양띠", relation: "작은 배려를 말로 전해요" },
    { zodiac: "원숭이띠", relation: "즐거운 대화로 시작해요" }, { zodiac: "닭띠", relation: "서로의 기준을 확인해요" },
    { zodiac: "개띠", relation: "편하게 의지할 방법을 나눠봐요" }, { zodiac: "돼지띠", relation: "고마운 마음을 자주 표현해요" },
  ] } });
  return {
    mock: true,
    content: ["화면 확인용 모의 운세입니다.", summary, ...sections.map(({ topic, text }) => `${topic}\n${text}`),
      ...practical_advice, encouragement.message, encouragement.alternative].join("\n\n"),
    interpretation: { summary, sections, practical_advice, encouragement },
    result: { saju: chart, ...(partner ? { partner_saju: mockSaju(partner) } : {}),
      period_start: annual ? `${target.slice(0, 4)}-01-01` : target,
      period_end: annual ? `${target.slice(0, 4)}-12-31` : target,
      scores: [], calculations },
  };
}

export function createMockAuthClient({ storage = defaultStorage(), delayMs = 120, readingDelayMs = 700 } = {}) {
  const latency = Math.min(1000, Math.max(0, Number(delayMs) || 0));
  const readingLatency = Math.min(3000, Math.max(0, Number(readingDelayMs) || 0));
  const storageObject = storage && ["object", "function"].includes(typeof storage) ? storage : null;
  const fallback = () => clone(storageObject ? storageStates.get(storageObject) || seed() : memoryState);
  function load() {
    if (storageObject && brokenStorage.has(storageObject)) return fallback();
    try {
      if (typeof storage?.getItem === "function") {
        const raw = storage.getItem(MOCK_STORAGE_KEY);
        if (!raw) return seed();
        let parsed;
        try { parsed = validateState(JSON.parse(raw)); } catch { return seed(); }
        return parsed ? clone(parsed) : seed();
      }
    } catch {
      if (storageObject) brokenStorage.add(storageObject);
    }
    return fallback();
  }
  function save(value) {
    if (storageObject) storageStates.set(storageObject, clone(value)); else memoryState = clone(value);
    if (storageObject && brokenStorage.has(storageObject)) return;
    try { storage?.setItem(MOCK_STORAGE_KEY, JSON.stringify(value)); }
    catch { if (storageObject) brokenStorage.add(storageObject); }
  }
  // Persist initial examples once so full-page navigation has the same sample state.
  save(load());
  function sessionValue(current) {
    return current.authenticated ? { authenticated: true, user: { id: USER_ID, nickname: "샘플 회원" },
      csrf_token: MOCK_CSRF, refresh_available: false, requires_birth_registration: current.birth === null }
      : { authenticated: false, user: null, csrf_token: null, refresh_available: false, requires_birth_registration: false };
  }
  function guard(current, options = {}, revision) {
    abort(options.signal);
    if (!current.authenticated || (revision !== undefined && current.revision !== revision)) {
      throw new AuthApiError("샘플 로그인을 다시 선택해 주세요.", "unauthorized", 401);
    }
    if (options.ownerId && options.ownerId !== USER_ID) {
      throw new AuthApiError("선택한 샘플 회원이 바뀌었어요.", "account_changed", 409);
    }
  }
  async function run(work, options = {}, member = true) {
    const before = load();
    if (member) guard(before, options); else abort(options.signal);
    await wait(latency, options.signal);
    const current = load();
    if (member) guard(current, options, before.revision);
    return clone(work(current));
  }
  function profile(current) { return { birth: clone(current.birth), updated_at: current.birth ? current.updated_at : null }; }
  function context(current, options) {
    if (current.authenticated && options?.ownerId) guard(current, options);
    return { session: sessionValue(current), profile: current.authenticated ? profile(current) : null };
  }
  function recordFor(current, id) {
    const found = current.profiles.find((record) => record.id === id);
    if (!found) throw new AuthApiError("샘플 프로필을 찾지 못했어요. 목록을 다시 확인해 주세요.", "profile_not_found", 404);
    return found;
  }
  function requiredBirth(current) {
    if (!current.birth) throw new AuthApiError("샘플 사주 정보를 먼저 등록해 주세요.", "birth_profile_required", 403);
    return current.birth;
  }
  const api = {
    isMock: true,
    exampleBirth: sampleBirth,
    providers(options) { return run(() => LOGIN_PROVIDERS.map((known) => ({ ...known, configured: true,
      login_path: `/v1/auth/browser/${known.provider}/login` })), options, false); },
    session(options) { return run(sessionValue, options, false); },
    login(provider = "naver", options = {}) {
      return run((current) => {
        if (!LOGIN_PROVIDERS.some((known) => known.provider === provider)) throw new AuthApiError("샘플 로그인 방법을 선택해 주세요.", "invalid_login_destination");
        current.authenticated = true; current.provider = provider; current.revision += 1;
        if (options.registered === false) { current.birth = null; current.profiles = []; }
        save(current); return sessionValue(current);
      }, options, false);
    },
    logout(_csrf, options = {}) {
      return run((current) => { current.authenticated = false; current.revision += 1; save(current); return { logged_out: true }; }, options, false);
    },
    reset({ registered = true, authenticated = true } = {}) {
      const current = seed({ registered, authenticated, revision: load().revision + 1 }); save(current);
      return clone(sessionValue(current));
    },
    memberOverview(options) {
      return run((current) => ({ ...context(current, options),
        saju: current.authenticated && current.birth ? mockSaju(current.birth) : null, saju_error: null }), options, false);
    },
    fortuneContext(options) {
      return run((current) => {
        const value = context(current, options);
        // An unregistered sample member can still inspect every fortune screen.
        if (current.authenticated && !current.birth) {
          value.profile = { birth: sampleBirth(), updated_at: null };
          value.session.requires_birth_registration = false;
        }
        return value;
      }, options, false);
    },
    getBirth(options) { return run(profile, options); },
    saveBirth(birth, options) {
      const snapshot = readMemberBirth(birth);
      return run((current) => { current.birth = snapshot; current.updated_at += 1; save(current); return profile(current); }, options);
    },
    patchBirth(changes, options) {
      const snapshot = clone(changes);
      return run((current) => { current.birth = readMemberBirth({ ...requiredBirth(current), ...snapshot });
        current.updated_at += 1; save(current); return profile(current); }, options);
    },
    getSaju(options) { return run((current) => mockSaju(requiredBirth(current)), options); },
    listProfiles(options) { return run((current) => ({ items: current.profiles }), options); },
    getProfile(id, options) { return run((current) => recordFor(current, id), options); },
    createProfile(value, options) {
      const snapshot = readRelatedProfile({ ...value?.birth, relation_text: value?.relation_text, alias: value?.alias });
      return run((current) => {
        requiredBirth(current);
        const id = `10000000-0000-4000-8000-${String(current.nextId++).padStart(12, "0")}`;
        const timestamp = ++current.updated_at;
        const record = { id, ...snapshot, created_at: timestamp, updated_at: timestamp };
        current.profiles.push(record); save(current); return record;
      }, options);
    },
    updateProfile(id, value, options) {
      const snapshot = readRelatedProfile({ ...value?.birth, relation_text: value?.relation_text, alias: value?.alias });
      return run((current) => {
        const previous = recordFor(current, id);
        const record = { ...previous, ...snapshot, updated_at: ++current.updated_at };
        current.profiles = current.profiles.map((item) => item.id === id ? record : item); save(current); return record;
      }, options);
    },
    getProfileSaju(id, options) { return run((current) => mockSaju(recordFor(current, id).birth), options); },
    calculateSaju(birth, { serviceId, ...options } = {}) {
      if (!findService(serviceId)) return Promise.reject(unknownService());
      const snapshot = readMemberBirth(birth);
      return run(() => mockSaju(snapshot), options);
    },
    calculateSajuPair(birth, partner, { serviceId, ...options } = {}) {
      const selected = findService(serviceId);
      if (!selected || !serviceOptions(selected).requiresPartner) return Promise.reject(unknownService());
      const first = readMemberBirth(birth); const second = readMemberBirth(partner);
      return run(() => ({ saju: mockSaju(first), partner_saju: mockSaju(second) }), options);
    },
    fortune(service, payload, options) {
      const selected = serviceFor(service); const snapshot = clone(payload);
      return run(() => mockFortune(selected, snapshot), options);
    },
    async readFortune(service, payload, { onPreview = () => {}, ...options } = {}) {
      const selected = serviceFor(service); const snapshot = clone(payload); const started = load(); guard(started, options);
      await wait(latency, options.signal); guard(load(), options, started.revision);
      const preview = { saju: mockSaju(snapshot.birth) };
      if (serviceOptions(selected).requiresPartner) preview.partner_saju = mockSaju(snapshot.partner);
      onPreview(preview);
      await wait(readingLatency, options.signal); guard(load(), options, started.revision);
      return mockFortune(selected, snapshot);
    },
  };
  return api;
}
