<p align="center">
  <a href="README.md">Русский</a> &nbsp; · &nbsp; <strong>English</strong>
</p>

<a href="https://vovamadeinhell.github.io/NextPin/"><img src="docs/assets/nextpin-en.png" width="100%" alt="NextPin — a strength training log for Telegram with local AI. Open the interactive demo" /></a>

<p align="center">
  <strong><a href="https://vovamadeinhell.github.io/NextPin/">Try the demo</a></strong>
  &nbsp; · &nbsp; <a href="https://github.com/vovamadeinhell/NextPin/releases/tag/v1.0.0">Download 1.0.0</a>
  &nbsp; · &nbsp; <a href="docs/GALLERY.md">Gallery</a>
  &nbsp; · &nbsp; <a href="docs/GUIDE.md">User guide</a>
  &nbsp; · &nbsp; <a href="docs/BOTHOST.md">Host your own bot</a>
</p>

**NextPin** is a strength training log for Telegram with **[local AI](#local-ai-in-the-bot)**. Tell the bot what you just lifted in Russian. **TinyASR** transcribes “Жим штанги лёжа, шестьдесят килограммов на восемь” and the bot asks you to confirm a **barbell bench press at 60 kg × 8**. After your workout, **Qwen3-0.6B** helps you compare working sets across sessions. Both models run on the bot server’s CPU.

**Try the [Mini App demo](https://vovamadeinhell.github.io/NextPin/)** without signing in. An upper-body workout is already in progress, with 28 completed sessions from the past ten weeks. Add 2.5 kg, tap **Записать подход** (Log a set), then open **Мышцы** (Muscles) to see the muscle map. Voice recognition and AI reviews require a deployed bot.

> The app, demo and voice commands are in Russian. The examples below pair Russian commands and button labels with English explanations.

## From logging sets to tracking progress

<table>
  <tr>
    <th width="33%">Log a set and rest</th>
    <th width="33%">Muscle map</th>
    <th width="33%">Training log</th>
  </tr>
  <tr>
    <td><a href="docs/assets/sets.gif"><img src="docs/assets/sets.gif" width="100%" alt="Adjust the weight and reps, log a set and extend the rest timer" /></a></td>
    <td><a href="docs/assets/map.gif"><img src="docs/assets/map.gif" width="100%" alt="Select a muscle group, switch to the rear view and check weekly volume" /></a></td>
    <td><a href="docs/assets/trends.gif"><img src="docs/assets/trends.gif" width="100%" alt="Browse the calendar, training volume, estimated one-rep max and body measurements" /></a></td>
  </tr>
</table>

<details>
<summary><strong>View screenshots</strong> · workout, gym, programs, history, strength and measurements</summary>
<br>
<p align="center">
  <a href="docs/assets/workout.png"><img width="31%" src="docs/assets/workout.png" alt="Working set"/></a>
  <a href="docs/assets/gym.png"><img width="31%" src="docs/assets/gym.png" alt="Favorite exercises at this gym"/></a>
  <a href="docs/assets/programs.png"><img width="31%" src="docs/assets/programs.png" alt="Custom training program"/></a>
</p>
<p align="center">
  <a href="docs/assets/diary.png"><img width="31%" src="docs/assets/diary.png" alt="Workout calendar"/></a>
  <a href="docs/assets/strength.png"><img width="31%" src="docs/assets/strength.png" alt="Strength over time"/></a>
  <a href="docs/assets/measure.png"><img width="31%" src="docs/assets/measure.png" alt="Body weight over time"/></a>
</p>

[Full gallery and Telegram branding](docs/GALLERY.md)

</details>

## Local AI in the bot

<table>
  <tr>
    <td width="36%" align="center" valign="top">
      <a href="docs/assets/qwen.png"><img src="docs/assets/qwen.png" width="100%" alt="Qwen review of two sample workouts. Seated chest press went from 22.5 kg for 11 reps to 30 kg for 8 reps" /></a>
    </td>
    <td valign="top">
      <h3>From voice message to draft set</h3>
      <p>Send a voice message of up to 30 seconds and 2 MB. <strong>Silero VAD</strong> detects speech, and <strong>TinyASR</strong> transcribes it in Russian. NextPin uses rules to extract the weight and reps. If the exercise name is unclear, <strong>Qwen</strong> helps rank matching exercises from the catalog.</p>
      <p>Check the draft in chat. NextPin saves the set only after you confirm it.</p>
      <h3>“Where did I improve?”</h3>
      <p>In the workout review, <strong>Qwen3-0.6B</strong> selects an exercise and a topic from a set of options. NextPin fills in the numbers from your log and shows the dates of the workouts it used.</p>
      <p>In this example, the seated chest press went from <strong>22.5 kg × 11</strong> to <strong>30 kg × 8</strong>. That’s 7.5 kg more for three fewer reps.</p>
      <p>Ask “How many working sets did I do?” and NextPin counts them directly without calling a model.</p>
    </td>
  </tr>
</table>

**Where your data goes.** The bot receives voice messages through Telegram and transcribes them on its own server. It does not store audio or transcripts in the training log database. Workout analysis requires your consent. In **Qwen** mode, your question and workout records stay on the bot server for analysis. In **Auto** mode, NextPin tries GigaChat via Cloud.ru first, sending your question and selected entries to the provider. If you reach the cloud quota or the connection fails, NextPin falls back to Qwen when available.

<details>
<summary><strong>Running on 2 vCPUs and 1 GiB of RAM</strong> · implementation and Docker test</summary>

[Speech recognition](server/tinyasr-worker.ts) runs in a separate process using WebAssembly. The [local inference runner](server/local-model.ts) runs Qwen on two CPU threads via `llama.cpp`. The quantized GGUF Q4_K_M weights take up about 397 MB. To limit peak memory use, the server runs only one speech recognition or text generation task at a time.

- **Speech recognition.** In a test with synthetic speech, [TinyASR](https://github.com/dkaraush/tinyasr) added an extra consonant at the start of “Жим штанги лёжа” (barbell bench press). The [parser](server/voice-parse.ts) still matched the exercise and produced a draft of 60 kg × 8. For ambiguous names, the [exercise matcher](server/voice-match.ts) limits the model’s choices to candidates from the catalog.
- **Workout review.** A [grammar for Qwen’s output](server/qwen.ts) restricts the model to valid combinations of exercise, topic and supporting detail. A [test using two workouts](scripts/check-qwen.mjs) checks the summary, set comparison and [answers based on logged data](server/session-facts.ts).

Build the image from the repository root with internet access. Then run the Qwen test with networking disabled. It uses sample workouts and requires no API keys.

```sh
docker build -t nextpin:local .
docker run --rm -i --network none --cpus 2 --memory 1g --memory-swap 1g \
  --user node --entrypoint node nextpin:local --import tsx --input-type=module \
  < scripts/check-qwen.mjs
```

To enable the assistant in Telegram, the bot owner currently needs to configure a cloud provider. Voice recognition works without a cloud API key. [Model setup](docs/BOTHOST.md#локальный-резерв-qwen) · [Data storage and processing](docs/DEVELOPMENT.md#голос-и-разбор-тренировок)

</details>

## More features

- **Gym profiles.** The [catalog](docs/NextPin-catalog.csv) covers 152 exercises and equipment variants. Search recognizes Russian aliases such as “бенч”, “жим лёжа” and “жим штанги лежа” for the bench press. Save working weights, photos, weight increments and machine settings separately for each gym.
- **Exercise substitutions.** If a machine is busy, choose a similar movement. NextPin suggests a weight based on your previous sets and the loads available on the new machine. The original exercise keeps its history.
- **Training programs.** Set the exercise order, number of sets, rep ranges and rest periods. Build a program from scratch, repeat a previous workout or plan a week of training.
- **Equipment-specific loads.** Enter dumbbell weights per hand. NextPin accounts for body weight on assisted exercises and shows plates per side for plate-loaded machines. You can also enter any valid weight manually.
- **Warm-ups and working sets.** Warm-ups stay in your history and are excluded from working volume. Mark a set as **Дискомфорт** (Discomfort) and NextPin blocks further sets of that exercise for the rest of the workout while the flag remains in place.
- **Progress tracking.** Compare weeks, follow working weights and estimated one-rep max (e1RM), and track body measurements. Export a workout summary as a PNG or your training log as JSON or CSV.

## Using Telegram at the gym

Send `/start`, tap **Записать подход** (Log a set), then choose a muscle group and exercise. Use the buttons below the message to adjust the weight, reps, set type and effort. Check the draft and tap **Записать** (Save).

| What to say or type | What happens |
| --- | --- |
| Say “Верхний блок пятьдесят на десять” | The bot drafts a lat pulldown set of 50 kg × 10. |
| Say “Ещё один такой же” | The bot offers to repeat the last set of the current workout. |
| Say “Поставь отдых на две минуты” | The bot asks you to confirm replacing the active rest timer with a two-minute countdown. |
| `/status` | See the current workout and available actions. |
| `/ai Сколько рабочих подходов в последней тренировке?` | With the assistant enabled, NextPin counts working sets in your last workout without calling a model. |

[Commands, weight formats and examples](docs/TELEGRAM.md#тренировка-в-чате)

**Where your log is stored.** The web demo saves changes in your browser. In Telegram, the chat and Mini App share a SQLite database on the bot owner’s server. You can log workouts and track progress without AI.

## Quick start

Install Node.js 24.11 or later and npm, then run the local simulator.

```sh
git clone https://github.com/vovamadeinhell/NextPin.git
cd NextPin
npm ci
npm run simulator
```

Open [127.0.0.1:4174](http://127.0.0.1:4174). Paste `жим лёжа 60 на 8` (bench press, 60 kg for 8 reps) into the chat, confirm the set and check it in the Mini App. The simulator uses a separate test database and runs without a bot token or AI models.

| Goal | How to get started |
| --- | --- |
| Run the demo from a file | Download [NextPin.html](https://github.com/vovamadeinhell/NextPin/releases/download/v1.0.0/NextPin.html) and open it in your browser. |
| Work on the UI | Run `npm run dev` to start Vite or `npm run build` to create a static build. |
| Host your own bot | Create a bot with BotFather, set `BOT_TOKEN` and `MINI_APP_URL`, and configure HTTPS. [Setup guide](docs/TELEGRAM.md#запуск-бота) |
| Deploy on BotHost | Connect the repository or upload the [deployment ZIP](https://github.com/vovamadeinhell/NextPin/releases/download/v1.0.0/NextPin-BotHost.zip). [Dockerfile, port and persistent storage](docs/BOTHOST.md) |

## Documentation

The guides and release notes below are in Russian.

| Audience | Resources |
| --- | --- |
| Lifters | [User guide](docs/GUIDE.md) · [Screenshots](docs/GALLERY.md) · [Exercise and command catalog](docs/NextPin-catalog.csv) |
| Bot owners | [BotFather setup and branding](docs/BOTFATHER.md) · [Telegram and API](docs/TELEGRAM.md) · [BotHost deployment](docs/BOTHOST.md) |
| Developers | [Project structure and tests](docs/DEVELOPMENT.md) · [Calculations and synchronization](docs/ARCHITECTURE.md) · [Release 1.0.0](docs/releases/v1.0.0.md) |

The frontend uses React 19, TypeScript, Zustand, Tailwind CSS and Recharts. The backend uses Node.js, SQLite and Zod. Run `npm run typecheck` and `npm test` to check your changes. [Running browser tests](docs/DEVELOPMENT.md#проверка-изменений)

Found a bug? [Open an issue](https://github.com/vovamadeinhell/NextPin/issues/new) with your version, platform and steps to reproduce it using demo data. Remove tokens, private messages and personal workout records before posting.

---

NextPin uses [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) ([MIT](public/liquid-glass.LICENSE.txt)), [Inter](public/inter.LICENSE.txt) and Lucide icons. [Artwork](docs/ART.md) · [Design references and UI principles](docs/ARCHITECTURE.md#интерфейс-и-оптика)
