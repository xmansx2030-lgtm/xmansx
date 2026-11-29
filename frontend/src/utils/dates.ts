/** تواريخ التقويم المحلية — الخادم يعمل بتاريخ المدرسة لا بـUTC.
 *
 * ‏`toISOString()` يحوّل إلى UTC، فبين منتصف الليل والثالثة فجرًا بتوقيت +03
 * يعطي تاريخ الأمس ويطلب المستخدم يومًا خاطئًا. لذلك تُبنى الأجزاء محليًا.
 */
export function localIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const schoolDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit",
});
const schoolTimeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Riyadh", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

// Matches Django's school-leave and gate date boundary.
export function schoolLocalDate(date: Date = new Date()): string {
  const parts = schoolDateFormat.formatToParts(date);
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
}

export function schoolLocalTime(date: Date = new Date()): string {
  return schoolTimeFormat.format(date);
}
