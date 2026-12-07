/** The texts of "lab", in every language DelphEye speaks. */
export const uk = {
  lab: {
    title: "Відповіді",
    askPlaceholder: "Спитай про свій комп'ютер: «де лежать мої ігри», «чому гріється», «створи папку»…",
    ask: "Спитати",
    chips: ["Чому гальмує?", "Що гріється?", "Хто їсть пам'ять?", "Де лежать мої ігри?", "Впорядкуй робочий стіл", "Що ти вмієш?"],
    fact: { cpu: "Процесор", memory: "Пам'ять", temp: "Температура", used: "Зайнято", free: "Вільно" },
    slow: { q: "Чому гальмує?", none: "Зараз нічого не гальмує: процесор і пам'ять вільні.", cpu: "Процесор зайнятий на {{value}}%: щось важке працює у фоні.", memory: "Пам'ять майже заповнена, найбільше її займає {{name}}.", hot: "Процесор перегрівся ({{temp}} °C) і сам знижує швидкість.", do: "Перевірити глибше" },
    memory: { q: "Хто займає пам'ять?", a: "Найбільше пам'яті займає {{name}}: {{size}} у {{count}} процесах.", do: "Відкрити процеси" },
    disk: { q: "Чи вистачає місця?", ok: "Місця достатньо: на {{drive}} вільно {{free}} ({{pct}}%).", low: "На {{drive}} лишилось лише {{free}} ({{pct}}%): варто звільнити місце.", freeShort: "{{value}} вільно", do: "Подивитись, що займає місце" },
    heat: { q: "Що гріється?", ok: "Усе в нормі: найгарячіше зараз {{temp}} °C.", cpu: "Процесор гарячий: {{temp}} °C. Перевір вентиляцію й пил.", gpu: "Відеокарта гаряча: {{temp}} °C. Перевір вентиляцію й пил.", unknown: "Датчики температури поки не відповіли.", cpuName: "Процесор", gpuName: "Відеокарта", why: "Без прав адміністратора частина датчиків недоступна; Моніторинг покаже, що видно.", do: "Відкрити моніторинг" },
    net: { q: "Що з мережею?", calm: "Мережа спокійна: великих завантажень зараз немає.", busy: "Мережа зайнята: ↓ {{down}}/с, ↑ {{up}}/с.", down: "Завантаження", up: "Відвантаження", do: "Хто користується мережею" },
    up: { q: "Як давно без перезавантаження?", ok: "Комп'ютер працює {{time}} — це нормально.", long: "Комп'ютер не перезавантажувався {{time}}: перезапуск часто прибирає дрібні збої й витоки пам'яті.", time: "Час роботи", procs: "Процесів", do: "Що відбувалося" },
  },
};

export const en: typeof uk = {
  lab: {
    title: "Answers",
    askPlaceholder: "Ask about your computer: \"where are my games\", \"why is it hot\", \"make a folder\"…",
    ask: "Ask",
    chips: ["Why is it slow?", "What is hot?", "What eats memory?", "Where are my games?", "Tidy the desktop", "What can you do?"],
    fact: { cpu: "Processor", memory: "Memory", temp: "Temperature", used: "Used", free: "Free" },
    slow: { q: "Why is it slow?", none: "Nothing is slowing it down now: the processor and memory are free.", cpu: "The processor is {{value}}% busy: something heavy runs in the background.", memory: "Memory is nearly full; {{name}} takes the most.", hot: "The processor is too hot ({{temp}} °C) and slows itself down.", do: "Look deeper" },
    memory: { q: "What takes the memory?", a: "{{name}} takes the most memory: {{size}} in {{count}} processes.", do: "Open processes" },
    disk: { q: "Is there enough space?", ok: "There is enough space: {{free}} free on {{drive}} ({{pct}}%).", low: "Only {{free}} left on {{drive}} ({{pct}}%): worth freeing some space.", freeShort: "{{value}} free", do: "See what takes the space" },
    heat: { q: "What is hot?", ok: "All normal: the hottest part is {{temp}} °C now.", cpu: "The processor is hot: {{temp}} °C. Check the airflow and dust.", gpu: "The graphics card is hot: {{temp}} °C. Check the airflow and dust.", unknown: "The temperature sensors have not answered yet.", cpuName: "Processor", gpuName: "Graphics card", why: "Without administrator rights some sensors are unavailable; Monitoring shows what can be seen.", do: "Open monitoring" },
    net: { q: "What about the network?", calm: "The network is calm: no big transfers right now.", busy: "The network is busy: ↓ {{down}}/s, ↑ {{up}}/s.", down: "Download", up: "Upload", do: "Who uses the network" },
    up: { q: "How long since a restart?", ok: "The computer has been on for {{time}} — that is fine.", long: "No restart for {{time}}: restarting often clears small glitches and memory leaks.", time: "Uptime", procs: "Processes", do: "What happened" },
  },
};
