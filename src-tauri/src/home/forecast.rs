//! What is coming, from how things went: the disk filling up, the processor running hotter than it used
//! to, crashes and internet outages becoming more frequent. Every forecast says what it is based on.
//! Asked for by the Eye, and told by itself (once in a few days) when one needs attention.

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::journal::Journal;
use crate::watcher::{kv_get, kv_set};

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Forecast {
    pub id: String,
    /// "info" (calm), "warn" or "risk".
    pub level: String,
    pub title_uk: String,
    pub text_uk: String,
    pub title_en: String,
    pub text_en: String,
}

const MONTHS_UK: [&str; 12] = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const MONTHS_EN: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/// Days since 1970-01-01 for a civil date, and back (Howard Hinnant's algorithms).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m, d)
}

/// "29 грудня" / "29 December" for a day `days` from today.
fn date_in(days: f64) -> (String, String) {
    // SAFETY: plain call.
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    let (_, m, d) = civil_from_days(days_from_civil(t.wYear as i64, t.wMonth as i64, t.wDay as i64) + days.round() as i64);
    let i = (m - 1).clamp(0, 11) as usize;
    (format!("{d} {}", MONTHS_UK[i]), format!("{d} {}", MONTHS_EN[i]))
}

fn gb(b: f64) -> String {
    format!("{:.1}", b / 1024f64.powi(3)).replace('.', ",")
}

/// A slope that one odd day cannot bend: the median of the slopes between every two points (Theil–Sen).
pub fn robust_slope(points: &[(f64, f64)]) -> Option<f64> {
    let mut s = Vec::new();
    for i in 0..points.len() {
        for j in i + 1..points.len() {
            let dx = points[j].0 - points[i].0;
            if dx > 0.0 {
                s.push((points[j].1 - points[i].1) / dx);
            }
        }
    }
    if s.is_empty() {
        return None;
    }
    s.sort_by(f64::total_cmp);
    Some(s[s.len() / 2])
}

/// The Windows drive: free space on the days it was seen (day number, free, total) over the last month →
/// when it runs out at this pace. Needs at least 5 days spread over a week.
pub fn disk(days: &[(f64, f64, f64)]) -> Option<Forecast> {
    if days.len() < 5 || days.last()?.0 - days.first()?.0 < 7.0 {
        return None;
    }
    let (_, now, total) = *days.last()?;
    let s = robust_slope(&days.iter().map(|d| (d.0, d.1)).collect::<Vec<_>>())?;
    let pct = now / total.max(1.0) * 100.0;
    if s > -0.25 * 1024f64.powi(3) {
        return Some(Forecast {
            id: "disk".into(),
            level: "info".into(),
            title_uk: "Місце на диску тримається".into(),
            text_uk: format!("Вільно {} ГБ ({:.0} %); за останні тижні воно майже не зменшується.", gb(now), pct),
            title_en: "Disk space holds".into(),
            text_en: format!("{} GB free ({:.0} %); it has hardly shrunk over the last weeks.", gb(now).replace(',', "."), pct),
        });
    }
    let left = now / -s;
    let (uk, en) = date_in(left);
    let level = if left < 14.0 { "risk" } else if left < 60.0 { "warn" } else { "info" };
    Some(Forecast {
        id: "disk".into(),
        level: level.into(),
        title_uk: format!("Диск заповниться приблизно за {:.0} дн.", left),
        text_uk: format!("Щодня зникає в середньому {} ГБ; лишилося {} ГБ. За такого темпу місце скінчиться близько {uk}. Варто прибрати зайве заздалегідь.", gb(-s), gb(now)),
        title_en: format!("The disk fills up in about {:.0} days", left),
        text_en: format!("On average {} GB goes each day; {} GB is left. At this pace space runs out around {en}. Worth clearing up in advance.", gb(-s).replace(',', "."), gb(now).replace(',', ".")),
    })
}

/// The processor's daily highest temperature: the last week against the three before.
pub fn heat(maxes: &[f64]) -> Option<Forecast> {
    if maxes.len() < 14 {
        return None;
    }
    let (before, last) = maxes.split_at(maxes.len() - 7);
    let avg = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let (b, l) = (avg(before), avg(last));
    if l - b < 5.0 || l < 80.0 {
        return None;
    }
    Some(Forecast {
        id: "heat".into(),
        level: if l >= 92.0 { "risk" } else { "warn" }.into(),
        title_uk: "Процесор гріється сильніше, ніж раніше".into(),
        text_uk: format!("Цього тижня найгарячіше в середньому {l:.0} °C, а раніше було {b:.0} °C. Так буває, коли забивається пилом радіатор чи висихає термопаста — ноутбук почне гальмувати й може вимикатися."),
        title_en: "The processor runs hotter than it used to".into(),
        text_en: format!("This week's daily highs average {l:.0} °C against {b:.0} °C before. Dust in the cooler or dried thermal paste does this — the laptop will slow down and may shut off."),
    })
}

/// A kind of trouble this week against the usual week of the three before.
pub fn more_often(id: &str, this_week: u32, three_weeks: u32, words: [&str; 4]) -> Option<Forecast> {
    let usual = three_weeks as f64 / 3.0;
    if this_week < 3 || (this_week as f64) < usual * 2.0 {
        return None;
    }
    Some(Forecast {
        id: id.into(),
        level: "warn".into(),
        title_uk: words[0].into(),
        text_uk: format!("{} {this_week} за тиждень, а зазвичай {usual:.0}. Якщо так піде далі, проблема наростатиме.", words[1]),
        title_en: words[2].into(),
        text_en: format!("{} {this_week} this week, against {usual:.0} usually. If it goes on like this, the trouble will grow.", words[3]),
    })
}

fn count(app: &AppHandle, kind: &str, like: &str, from: i64, to: i64) -> u32 {
    app.state::<Journal>()
        .with(|db| db.query_row("SELECT COUNT(*) FROM watcher_alerts WHERE kind = ?1 AND values_json LIKE ?2 AND at >= ?3 AND at < ?4", rusqlite::params![kind, like, from, to], |r| r.get::<_, u32>(0)))
        .unwrap_or(0)
}

/// Every forecast there is grounds for now.
pub fn all(app: &AppHandle) -> Vec<Forecast> {
    let rows: Vec<(String, Option<f64>, Option<f64>, Option<f64>)> = app
        .state::<Journal>()
        .with(|db| {
            let mut q = db.prepare("SELECT day, disk_free, disk_total, cpu_temp_max FROM health_daily ORDER BY day DESC LIMIT 30")?;
            let r = q
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?.map(|x| x as f64), r.get::<_, Option<i64>>(2)?.map(|x| x as f64), r.get::<_, Option<f64>>(3)?)))?
                .filter_map(Result::ok)
                .collect();
            Ok(r)
        })
        .unwrap_or_default();
    let mut rows = rows;
    rows.reverse();
    let mut out = Vec::new();
    let day_no = |d: &str| {
        let p: Vec<i64> = d.split('-').filter_map(|x| x.parse().ok()).collect();
        (p.len() == 3).then(|| days_from_civil(p[0], p[1], p[2]) as f64)
    };
    let disk_days: Vec<(f64, f64, f64)> = rows.iter().filter_map(|r| Some((day_no(&r.0)?, r.1?, r.2?))).collect();
    out.extend(disk(&disk_days));
    let maxes: Vec<f64> = rows.iter().filter_map(|r| r.3).collect();
    out.extend(heat(&maxes));
    let now = crate::timeline::now();
    let week = 7 * 86_400;
    let pair = |kind: &str, like: &str| (count(app, kind, like, now - week, now + 1), count(app, kind, like, now - 4 * week, now - week));
    let (a, b) = pair("crash", "%");
    out.extend(more_often("crashes", a, b, ["Збоїв більшає", "Збоїв:", "Crashes are getting more frequent", "Crashes:"]));
    let (a, b) = pair("home", "%\"event\":\"internet-down\"%");
    out.extend(more_often("outages", a, b, ["Інтернет зникає частіше", "Інтернет зникав", "The internet drops more often", "Internet outages:"]));
    let (a, b) = pair("home", "%\"event\":\"new-device\"%");
    out.extend(more_often("strangers", a, b, ["Нових пристроїв у мережі більше, ніж зазвичай", "Нових пристроїв:", "More new devices on the network than usual", "New devices:"]));
    out
}

/// Tells a forecast that needs attention by itself, once in three days per forecast.
pub fn tell(app: &AppHandle) {
    let j = app.state::<Journal>();
    let now = crate::timeline::now();
    for f in all(app).into_iter().filter(|f| f.level != "info") {
        let key = format!("home:fc:{}", f.id);
        let last: i64 = kv_get(&j, &key).and_then(|v| v.parse().ok()).unwrap_or(0);
        if now - last < 3 * 86_400 {
            continue;
        }
        kv_set(&j, &key, &now.to_string());
        super::guard::alert(app, &f.level, "forecast", (f.title_uk.clone(), f.text_uk.clone()), (f.title_en.clone(), f.text_en.clone()), json!({ "id": f.id }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const G: f64 = 1024.0 * 1024.0 * 1024.0;

    #[test]
    fn a_disk_losing_space_runs_out_on_a_date() {
        let days: Vec<(f64, f64, f64)> = (0..10).map(|i| (i as f64, (50.0 - 2.0 * i as f64) * G, 500.0 * G)).collect();
        let f = disk(&days).unwrap();
        assert_eq!(f.level, "warn");
        // 32 GB left at 2 GB a day: 16 days.
        assert!(f.title_uk.contains("16"), "{}", f.title_uk);
        let steady: Vec<(f64, f64, f64)> = (0..10).map(|i| (i as f64, 120.0 * G, 500.0 * G)).collect();
        assert_eq!(disk(&steady).unwrap().level, "info");
        // One big download among steady days does not make a trend.
        let mut jump = steady.clone();
        jump[5].1 -= 60.0 * G;
        assert_eq!(disk(&jump).unwrap().level, "info");
        // Too few days, or days too close together: no forecast.
        assert!(disk(&days[..4]).is_none());
        let close: Vec<(f64, f64, f64)> = (0..6).map(|i| (i as f64 * 0.5, 100.0 * G, 500.0 * G)).collect();
        assert!(disk(&close).is_none());
    }

    #[test]
    fn heat_and_frequency_need_a_real_change() {
        let mut m = vec![80.0; 21];
        m.extend(vec![90.0; 7]);
        assert_eq!(heat(&m).unwrap().level, "warn");
        assert!(heat(&vec![85.0; 28]).is_none());
        assert!(more_often("x", 6, 3, ["a", "b", "c", "d"]).is_some());
        assert!(more_often("x", 2, 0, ["a", "b", "c", "d"]).is_none());
        assert!(more_often("x", 4, 12, ["a", "b", "c", "d"]).is_none());
        assert_eq!(robust_slope(&[(0.0, 1.0), (1.0, 2.0), (2.0, 3.0), (3.0, 40.0), (4.0, 5.0), (5.0, 6.0)]), Some(1.0));
        assert_eq!(civil_from_days(days_from_civil(2026, 12, 6) + 30), (2027, 1, 5));
    }
}
