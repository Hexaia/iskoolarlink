// frontend/js/student/schedule-format.js
// Turns class meetings into readable lines, for Academic information and
// the Registration form. Meetings with the same time and room are joined:
//   [{day:1,start:'08:00',end:'09:30',roomCode:'DIT 201'}, {day:3,...same}]
//   -> [{ days: 'Mon/Wed', time: '8:00–9:30 AM', room: 'DIT 201' }]

const SHORT_DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "13:30" -> { text: "1:30", half: "PM" } */
function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return { text: `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`, half: h < 12 ? 'AM' : 'PM' };
}

/** "08:00"-"09:30" -> "8:00–9:30 AM";  "11:00"-"13:00" -> "11:00 AM–1:00 PM" */
export function timeRange(start, end) {
  const a = clock(start);
  const b = clock(end);
  return a.half === b.half ? `${a.text}–${b.text} ${b.half}` : `${a.text} ${a.half}–${b.text} ${b.half}`;
}

export function groupMeetings(meetings) {
  const groups = [];
  for (const m of meetings) {
    const found = groups.find((g) => g.start === m.start && g.end === m.end && g.room === m.roomCode);
    if (found) found.dayList.push(m.day);
    else groups.push({ start: m.start, end: m.end, room: m.roomCode, dayList: [m.day] });
  }
  return groups.map((g) => ({
    days: g.dayList.sort((x, y) => x - y).map((d) => SHORT_DAYS[d]).join('/'),
    time: timeRange(g.start, g.end),
    room: g.room,
  }));
}