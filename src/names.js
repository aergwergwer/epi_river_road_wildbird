// 화면·슬라이드에 보이는 이름 통일. 자료(국립생물자원관 조사지역·경계, 하천 자료)의 원래 이름은 연결에 그대로 쓰고, 보여 줄 때만 바꾼다.
// 미호천은 2022년 '미호강'으로 이름이 바뀌었다(국립생물자원관 자료는 아직 '미호천').
export const DISPLAY_NAMES = new Map([['미호천', '미호강']]);
export const displayName = name => DISPLAY_NAMES.get(String(name).trim()) || name;
