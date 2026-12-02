// The marketplace's code modules, built in here like vectiq-rs does, with their metadata for config/registry.
// Each module lives in ./<id>/index.js; its meta() is the source of truth (a test keeps this list in sync).
export const MARKET_MODULES = [
  {
    "name": "ai_automod",
    "label": "AI automod",
    "group": "Safety",
    "help": "An AI model reads each message against your rules and removes what breaks them",
    "provides": "automod",
    "default": false,
    "fields": [
      {
        "path": "ai_automod.base_url",
        "label": "API address",
        "type": "text",
        "help": "An OpenAI-compatible /v1 address (OpenAI, OpenRouter, Ollama, LM Studio...)",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "ai_automod.model",
        "label": "Model",
        "type": "text",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "ai_automod.api_key_env",
        "label": "API key variable",
        "type": "text",
        "help": "Name of the .env variable with the key",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "ai_automod.rules",
        "label": "Your rules",
        "type": "longtext",
        "help": "Plain words; the model judges messages against them",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "ai_automod.action",
        "label": "What to do",
        "type": "enum",
        "help": "",
        "options": [
          "delete",
          "warn",
          "timeout",
          "log"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "ai_automod.min_chars",
        "label": "Shortest message to check",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 2000
      },
      {
        "path": "ai_automod.max_per_minute",
        "label": "Most checks per minute",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 10000
      }
    ]
  },
  {
    "name": "fable",
    "label": "Fable",
    "group": "Fun",
    "help": "A Mudae-style character gacha: !roll anime characters, react to claim them, then collect, wish, trade, steal and merge.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "fable.rolls_per_hour",
        "label": "Rolls per hour",
        "type": "int",
        "help": "How many !roll each person gets per hour",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 100
      },
      {
        "path": "fable.claim_cooldown_hours",
        "label": "Hours between claims",
        "type": "number",
        "help": "Each person can claim one character per this many hours",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 48
      },
      {
        "path": "fable.claim_window_seconds",
        "label": "Seconds to claim a roll",
        "type": "int",
        "help": "How long a rolled character can be claimed",
        "options": [],
        "restart": false,
        "min": 5,
        "max": 600
      },
      {
        "path": "fable.wish_priority_seconds",
        "label": "Wish priority (seconds)",
        "type": "int",
        "help": "People who wished for a character get this long to claim it first",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 120
      },
      {
        "path": "fable.claim_emoji",
        "label": "Claim emoji",
        "type": "text",
        "help": "React with this to claim",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.channels",
        "label": "Play only in these channels",
        "type": "list",
        "help": "Channel names or ids. Empty means everywhere.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.skip_owned",
        "label": "Avoid characters that are already owned",
        "type": "bool",
        "help": "Rolls pick unowned characters when there are any",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.allow_trading",
        "label": "Allow !givechar and !trade",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.allow_stealing",
        "label": "Allow !steal",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.steal_cost",
        "label": "Coins per steal attempt",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 10000
      },
      {
        "path": "fable.steal_cooldown_hours",
        "label": "Hours between steal attempts",
        "type": "number",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 720
      },
      {
        "path": "fable.allow_merging",
        "label": "Allow !merge",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.allow_shop",
        "label": "Allow !fshop",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "fable.daily_coins",
        "label": "Coins from !fdaily (only when Vectiq's economy is off)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 100000
      },
      {
        "path": "fable.page_size",
        "label": "Characters per !harem page",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 3,
        "max": 25
      }
    ]
  },
  {
    "name": "kitsune",
    "label": "Kitsune",
    "group": "Fun",
    "help": "The Fox Mafia's anime fox-girl: !kit chats in text, !kitsune answers in a lip-synced talking video with subtitles.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "kitsune.ollama_host",
        "label": "Ollama address",
        "type": "text",
        "help": "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.model",
        "label": "Model",
        "type": "text",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.api_key_env",
        "label": "Ollama key variable",
        "type": "text",
        "help": "Name of the .env variable with the Ollama key",
        "options": [],
        "restart": false,
        "min": null,
        "max": null,
        "private": true
      },
      {
        "path": "kitsune.novelai_token_env",
        "label": "NovelAI token variable",
        "type": "text",
        "help": "Name of the .env variable with the NovelAI token (her voice)",
        "options": [],
        "restart": false,
        "min": null,
        "max": null,
        "private": true
      },
      {
        "path": "kitsune.voice",
        "label": "NovelAI voice",
        "type": "text",
        "help": "The voice seed. Her usual voice is Aurae.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.sprites_url",
        "label": "Sprite host",
        "type": "text",
        "help": "Where her 20 sprite frames are downloaded from, once. A folder path on the bot's computer works too (mood/frame.webp).",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.channels",
        "label": "Only in these channels",
        "type": "list",
        "help": "Names or ids. Leave empty for every channel.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.chat_channels",
        "label": "Chat in these channels",
        "type": "list",
        "help": "She answers every message here, no command needed (replies included).",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.chat_mode",
        "label": "Answer there with",
        "type": "enum",
        "help": "",
        "options": [
          "video",
          "text"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.allow_dms",
        "label": "Answer in DMs",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.react_mood",
        "label": "React with her mood",
        "type": "bool",
        "help": "Her mood as an emoji on the message she's answering.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.emotion",
        "label": "How she picks a mood",
        "type": "enum",
        "help": "keywords: no download. distilbert: the original model (needs transformers and torch installed).",
        "options": [
          "keywords",
          "distilbert"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.compact_after",
        "label": "Summarise memory after",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 2,
        "max": 50
      },
      {
        "path": "kitsune.keep_recent",
        "label": "Exchanges kept word for word",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 20
      },
      {
        "path": "kitsune.video_size",
        "label": "Video size (px)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 128,
        "max": 512
      },
      {
        "path": "kitsune.subtitles",
        "label": "Subtitles",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "kitsune.lipsync",
        "label": "Lip-sync",
        "type": "enum",
        "help": "smooth: 24 fps. neku: 16 fps with three mouth levels.",
        "options": [
          "smooth",
          "neku"
        ],
        "restart": false,
        "min": null,
        "max": null
      }
    ]
  },
  {
    "name": "piston",
    "label": "Run code",
    "group": "Utility",
    "help": "!run code in 80+ languages right in chat, on a Piston server. Edit your message to run it again.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "piston.piston_url",
        "label": "Piston server",
        "type": "text",
        "help": "Your own Piston, like http://localhost:2000/api/v2/piston. The public one needs a whitelisted key.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "piston.api_key_env",
        "label": "Key variable in .env",
        "type": "text",
        "help": "Only needed for a server that asks for a key",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "piston.channels",
        "label": "Only in these channels",
        "type": "list",
        "help": "Channel names or ids. Empty means everywhere.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "piston.allow_dms",
        "label": "Also in DMs",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "piston.edit_to_rerun",
        "label": "Edit a message to run it again",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "piston.runs_per_minute",
        "label": "Runs per person per minute",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 120
      },
      {
        "path": "piston.max_lines",
        "label": "Lines of output shown",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 5,
        "max": 80
      },
      {
        "path": "piston.run_timeout_ms",
        "label": "Run time limit (ms)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 500,
        "max": 60000
      },
      {
        "path": "piston.compile_timeout_ms",
        "label": "Compile time limit (ms)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1000,
        "max": 60000
      },
      {
        "path": "piston.request_timeout",
        "label": "Seconds to wait for the server",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 5,
        "max": 300
      }
    ]
  },
  {
    "name": "quantum",
    "label": "Quantum",
    "group": "Education",
    "help": "Quantum circuits in chat: Q text, micro QASM or MicroQiskit with IBM-style pictures and Bloch spheres",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "quantum.channels",
        "label": "Only in these channels",
        "type": "list",
        "help": "Channel names or ids. Empty means everywhere.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "quantum.allow_dms",
        "label": "Also in DMs",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "quantum.output",
        "label": "Answer with",
        "type": "enum",
        "help": "A picture, text in code blocks, or both. Anyone can add text or picture to the first line.",
        "options": [
          "picture",
          "text",
          "both"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "quantum.shots",
        "label": "Shots",
        "type": "int",
        "help": "How many times a measured circuit is run",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 100000
      },
      {
        "path": "quantum.max_qubits",
        "label": "Most qubits",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 14
      },
      {
        "path": "quantum.max_gates",
        "label": "Most gates",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 10,
        "max": 5000
      },
      {
        "path": "quantum.max_spheres",
        "label": "Bloch spheres shown",
        "type": "int",
        "help": "Shown in one row; qubits past this get no sphere",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 6
      },
      {
        "path": "quantum.assets_url",
        "label": "Fonts and lab from",
        "type": "text",
        "help": "Leave empty for this marketplace, or a folder on the bot's computer",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      }
    ]
  },
  {
    "name": "reactions",
    "label": "Anime reactions",
    "group": "Fun",
    "help": "Drops an anime reaction picture when someone says your trigger words, or mentions a mood. You set the words, the chance and the mode.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "reactions.mode",
        "label": "Trigger mode",
        "type": "enum",
        "help": "words: only your trigger lines. category: mentioning a mood is enough. both: your words first, then the mood.",
        "options": [
          "both",
          "words",
          "category"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.triggers",
        "label": "Trigger words",
        "type": "longtext",
        "help": "One line per category: “happy: yay, good news”. Add @chance to a line (“sad@80: rip”). Use “any” for a random category. A line starting with # is off.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.chance",
        "label": "Chance for your words (%)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 100
      },
      {
        "path": "reactions.category_chance",
        "label": "Chance for the general mode (%)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 100
      },
      {
        "path": "reactions.categories",
        "label": "Categories allowed",
        "type": "list",
        "help": "Leave empty for all 15. Limits the general mode and random picks.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.whole_words",
        "label": "Match whole words only",
        "type": "bool",
        "help": "Off: “yay” also fires inside “yayyy”.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.cooldown",
        "label": "Cooldown per channel (seconds)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 3600
      },
      {
        "path": "reactions.max_length",
        "label": "Ignore messages longer than",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 20,
        "max": 4000
      },
      {
        "path": "reactions.channels",
        "label": "Only in these channels",
        "type": "list",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.allow_dms",
        "label": "Also in DMs",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.reply",
        "label": "Reply to the message",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.source",
        "label": "Pictures from",
        "type": "enum",
        "help": "auto: your folder when the category has pictures there, else download. local: only your folder. online: only download.",
        "options": [
          "auto",
          "local",
          "online"
        ],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.header_text",
        "label": "Text under the header",
        "type": "text",
        "help": "Optional line in the embed under the category title. {user} is the person's name.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.images_dir",
        "label": "Picture folder",
        "type": "text",
        "help": "Folders named like the categories, each with pictures. Blank: data/reactions/images",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "reactions.base_url",
        "label": "Picture host",
        "type": "text",
        "help": "Where the pictures are downloaded from, as <host>/<category>/<picture>. Default: this marketplace.",
        "options": [],
        "restart": false,
        "min": null,
        "max": null,
        "private": true
      },
      {
        "path": "reactions.max_mb",
        "label": "Largest picture (MB)",
        "type": "number",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0.5,
        "max": 50
      }
    ]
  },
  {
    "name": "vectoria",
    "label": "Vectoria",
    "group": "Fun",
    "help": "A talking pixel-art expert on Vector bots and WebXDC: !vec answers in text, !vectoria in a lip-synced video.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "vectoria.ollama_host",
        "label": "Ollama address",
        "type": "text",
        "help": "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.model",
        "label": "Model",
        "type": "text",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.api_key_env",
        "label": "API key variable",
        "type": "text",
        "help": "Name of the .env variable with the Ollama key",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.web_tools",
        "label": "Search the web",
        "type": "bool",
        "help": "Lets her search and read pages through Ollama's web API (needs the key)",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.knowledge",
        "label": "Use her notes",
        "type": "bool",
        "help": "Built-in notes on the Vector SDKs and WebXDC",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.channels",
        "label": "Only in these channels",
        "type": "list",
        "help": "Channel names or ids; empty means everywhere",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.allow_dms",
        "label": "Answer in DMs",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.compact_after",
        "label": "Summarise memory after",
        "type": "int",
        "help": "Exchanges with one person before older ones are summarised into her memory of them",
        "options": [],
        "restart": false,
        "min": 2,
        "max": 50
      },
      {
        "path": "vectoria.keep_recent",
        "label": "Exchanges kept word for word",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 20
      },
      {
        "path": "vectoria.max_sentences",
        "label": "Sentences per video",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 6
      },
      {
        "path": "vectoria.video_size",
        "label": "Video size (px)",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 128,
        "max": 512
      },
      {
        "path": "vectoria.vhs",
        "label": "VHS look",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.vhs_strength",
        "label": "VHS strength",
        "type": "number",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 2
      },
      {
        "path": "vectoria.subtitles",
        "label": "Subtitles",
        "type": "bool",
        "help": "",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      },
      {
        "path": "vectoria.max_kb",
        "label": "Largest video (KB)",
        "type": "int",
        "help": "0 for no limit",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 5000
      },
      {
        "path": "vectoria.pitch",
        "label": "Voice pitch",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 255
      },
      {
        "path": "vectoria.speed",
        "label": "Voice speed",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 1,
        "max": 255
      },
      {
        "path": "vectoria.mouth",
        "label": "Voice mouth",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 255
      },
      {
        "path": "vectoria.throat",
        "label": "Voice throat",
        "type": "int",
        "help": "",
        "options": [],
        "restart": false,
        "min": 0,
        "max": 255
      },
      {
        "path": "vectoria.sam_bin",
        "label": "SAM program",
        "type": "text",
        "help": "Path to a sam binary; blank uses the one !vecvoice builds",
        "options": [],
        "restart": false,
        "min": null,
        "max": null
      }
    ]
  },
  {
    "name": "visualnovel",
    "label": "Visual Novel",
    "group": "Fun",
    "help": "Talk with Gwen, an AI visual-novel character who answers as a scene: her expression, where you are, her line in the dialogue box.",
    "provides": "",
    "default": false,
    "fields": [
      {
        "path": "visualnovel.character_name",
        "label": "Her name",
        "type": "text",
        "help": "",
        "options": []
      },
      {
        "path": "visualnovel.persona",
        "label": "Personality",
        "type": "longtext",
        "help": "Who she is and how she talks. Empty uses the built-in Gwen.",
        "options": []
      },
      {
        "path": "visualnovel.start_place",
        "label": "Where you meet",
        "type": "enum",
        "help": "",
        "options": [
          "bridge",
          "swing",
          "grove",
          "path",
          "greenhouse",
          "house",
          "table"
        ]
      },
      {
        "path": "visualnovel.channels",
        "label": "Chat in these channels",
        "type": "list",
        "help": "She answers every message in these channels without !vn",
        "options": []
      },
      {
        "path": "visualnovel.allow_dms",
        "label": "Also in DMs",
        "type": "bool",
        "help": "",
        "options": []
      },
      {
        "path": "visualnovel.ollama_host",
        "label": "Ollama address",
        "type": "text",
        "help": "ollama.com (cloud, needs a key) or your own server, like http://localhost:11434",
        "options": []
      },
      {
        "path": "visualnovel.model",
        "label": "Model",
        "type": "text",
        "help": "",
        "options": []
      },
      {
        "path": "visualnovel.api_key_env",
        "label": "API key variable in .env",
        "type": "text",
        "help": "",
        "options": []
      },
      {
        "path": "visualnovel.temperature",
        "label": "Creativity",
        "type": "number",
        "help": "0 is predictable, 1.5 is wild",
        "options": [],
        "min": 0,
        "max": 2
      },
      {
        "path": "visualnovel.history_messages",
        "label": "Messages she remembers",
        "type": "int",
        "help": "Per person; older ones are dropped",
        "options": [],
        "min": 2,
        "max": 200
      },
      {
        "path": "visualnovel.timeout",
        "label": "Seconds to wait for the model",
        "type": "int",
        "help": "",
        "options": [],
        "min": 10,
        "max": 600
      },
      {
        "path": "visualnovel.assets_url",
        "label": "Pictures from",
        "type": "text",
        "help": "Leave empty for this marketplace, or a folder on the bot's computer",
        "options": []
      }
    ]
  }
];
