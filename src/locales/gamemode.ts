/** The texts of "gamemode", in every language DelphEye speaks. */
export const uk = {
  gamemode: {
    title: "Ігровий режим",
    lead: "Коли гра (чи фільм, презентація) займає весь екран, DelphEye відступає, щоб не забирати ні кадру.",
    points: {
      priority: "Сам DelphEye працює з нижчим пріоритетом — гра отримує процесор першою.",
      wait: "Щоденні оновлення програм і повільні огляди Машини часу чекають кінця гри.",
      alerts: "Неважливі сповіщення відкладаються й після гри приходять одним рядком.",
      safe: "Захист працює як завжди: загрози й перегрів видно одразу.",
    },
    now: { active: "Зараз увімкнений · {{minutes}} хв · відкладено сповіщень: {{held}}", waiting: "Чекає: увімкнеться сам, щойно щось займе весь екран", off: "Вимкнений: DelphEye поводиться однаково і в грі" },
  },
};

export const en: typeof uk = {
  gamemode: {
    title: "Game mode",
    lead: "When a game (or a film, a presentation) fills the screen, DelphEye steps back so it takes not a single frame.",
    points: {
      priority: "DelphEye itself runs at a lower priority — the game gets the processor first.",
      wait: "Daily program updates and the time machine's slow looks wait for the game to end.",
      alerts: "Alerts that can wait are held and come in one line after the game.",
      safe: "Protection works as always: threats and overheating are shown at once.",
    },
    now: { active: "On now · {{minutes}} min · alerts held: {{held}}", waiting: "Waiting: it switches on by itself as soon as something fills the screen", off: "Off: DelphEye behaves the same in games" },
  },
};
