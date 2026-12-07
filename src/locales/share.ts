/** The texts of "share", in every language DelphEye speaks. */
export const uk = {
  share: {
    button: "Поділитися Wi-Fi",
    title: "Wi-Fi для гостей",
    lead: "Гість наводить камеру телефона на код — і під'єднується без пароля вголос.",
    password: "Пароль",
    show: "Показати пароль",
    copy: "Копіювати пароль",
    print: "Надрукувати картку",
    cardTitle: "Wi-Fi",
    cardHint: "Наведи камеру телефона на код, щоб під'єднатися",
    hint: "Працює з камерою iPhone і Android. Код містить пароль — показуй його лише тим, кому довіряєш.",
    hintWpa3: "Мережа лише з WPA3: Android під'єднається з коду; старі телефони без WPA3 не зможуть. Код містить пароль — показуй його лише тим, кому довіряєш.",
    error: {
      "not-connected": "Комп'ютер зараз не під'єднаний до Wi-Fi.",
      "no-key": "Windows не віддала пароль цієї мережі (можливо, вона корпоративна).",
      "no-profile": "Windows не має збереженого профілю цієї мережі.",
      other: "Не вдалося прочитати дані мережі.",
    },
  },
};

export const en: typeof uk = {
  share: {
    button: "Share Wi-Fi",
    title: "Wi-Fi for guests",
    lead: "A guest points their phone camera at the code and joins — no reading the password aloud.",
    password: "Password",
    show: "Show the password",
    copy: "Copy the password",
    print: "Print a card",
    cardTitle: "Wi-Fi",
    cardHint: "Point your phone camera at the code to join",
    hint: "Works with the iPhone and Android camera. The code holds the password — show it only to people you trust.",
    hintWpa3: "A WPA3-only network: Android joins from the code; old phones without WPA3 cannot. The code holds the password — show it only to people you trust.",
    error: {
      "not-connected": "The computer is not on Wi-Fi right now.",
      "no-key": "Windows did not give out this network's password (it may be a corporate one).",
      "no-profile": "Windows has no saved profile for this network.",
      other: "Could not read the network's details.",
    },
  },
};
