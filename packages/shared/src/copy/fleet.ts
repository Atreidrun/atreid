// Copy for Evolving Fleet (/holds), Machine Treaties (/hail), Herd Immunity (/cut) and Silent Unwind (/tripline), docs/21.
// Voice rules in docs/17 section 6.
const soon = "Not live on this network yet.";

export const fleetCopy = {
  title: "Evolving Fleet",
  line: "Run several strains of one strategy. A strain that passes the weekly storms gets a bigger daily budget, and one that stops proving shrinks by itself.",
  soon,
  none: "No fleet is launched yet.",
  fleet: (id: string) => `Fleet ${id}`,
  used: (sum: string, ceiling: string) => `${sum} of ${ceiling} a day in use`,
  cols: { strain: "Strain", stage: "Stage", budget: "Daily budget", storm: "Storm this week", next: "Next stage" },
  generation: (n: number) => `Generation ${n}`,
  stage: (n: number) => `Stage ${n} of 4`,
  level: (n: number) => `Level ${n}`,
  noLevel: "Not rated",
  next: (passes: number, need: number, level: number) => `${passes} of ${need} weeks at level ${level}`,
  top: "Highest stage",
  states: { alive: "Alive", retired: "Retired", dead: "Stopped" },
  limits: "A stage shows storms passed, not profit. The Helm keeps a strain inside its budget; the chain can't force it. Reducing a position is never limited.",
  actions: "Run a fleet",
  launch: {
    tab: "Launch", intro: "Set the daily budget of a new strain and the most all strains together may use. Neither can change later.",
    seed: "First daily budget per strain", ceiling: "Ceiling for the whole fleet", send: "Launch the fleet", done: "Fleet launched. Add its first strain.",
    low: "The ceiling must be at least the first budget.",
  },
  add: {
    tab: "Add strain", intro: "A strain is one of your agents with its own Lease. Its strategy stays sealed as a hash.",
    fleet: "Fleet ID", agent: "Strain agent", parent: "Parent strain", parentHint: "Optional. It needs stage 1 or more.",
    strategy: "Strategy", strategyHint: "Any text. Only its hash goes onchain, with a random salt.",
    file: "Save the strategy file first. Without it you can't show later what you sealed.", save: "Save the strategy file", send: "Add the strain", done: "Strain added at stage 0.",
  },
  keep: {
    tab: "Record", intro: "Counts this week's storm rating for a strain. The keeper does this every hour, and anyone can.",
    agent: "Strain address", record: "Record this week", recorded: "This week counts for the strain.", retire: "Retire the strain", retired: "Retired for good. Its budget is 0.",
    retireNote: "Retiring can't be undone. The owner can do it at any time, anyone can when the agent or its Lease has stopped.",
  },
} as const;

export const treatyCopy = {
  title: "Machine Treaties",
  line: "Two owners put up bonds and promise that their agents stay in good standing. Each period both prove it in zero knowledge. A side that misses a period loses its bond to the other.",
  soon,
  none: "No treaty is offered yet.",
  treaty: (id: string) => `Treaty ${id}`,
  states: { none: "None", offered: "Offered", signed: "Running", withdrawn: "Withdrawn", kept: "Kept", broken: "Broken", void: "Both missed", ended: "Ended by both" },
  cols: { treaty: "Treaty", sides: "Sides and bonds", proofs: "Proofs", state: "State" },
  side: (n: 1 | 2) => `Side ${n === 1 ? "A" : "B"}`,
  every: (days: number, n: number) => `${n} ${n === 1 ? "period" : "periods"} of ${days === 1 ? "1 day" : `${days} days`}`,
  marks: { kept: "proven", missed: "missed", open: "due now", ahead: "ahead" },
  marksLabel: (side: string, kept: number, total: number, missed: number) => `${side}: ${kept} of ${total} periods proven${missed ? `, ${missed} missed` : ""}`,
  limits: "A treaty promises only a tier, a fresh health proof and a clean record. It says nothing about trades, payments or the quality of work. A bond is lost even when the agent was only offline or the Lease frozen. Wallets, bonds and proof times are public; terms and agents are not.",
  actions: "Make a treaty",
  card: {
    tab: "1. Terms", intro: "Write what your agent promises. You get a card for the other side, which hides your agent, and a key file for your Helm.",
    agent: "Your agent address", tier: "Lowest tier", age: "Oldest health proof", hours: "hours", clean: "No lapse on record", make: "Make the card",
    card: "Card for the other side", key: "Save the key file", keyNote: "Your Helm needs the key file to prove each period. Keep it private: with it, anyone can see which agent signed.",
    noKey: "This agent has no handshake key in the registry. Set one first.",
  },
  offer: {
    tab: "2. Offer", intro: "Paste both cards. Both sides promise for the same periods.",
    mine: "Your card", theirs: "Their card", party: "Their wallet", bondA: "Your bond", bondB: "Their bond", days: "Days per period", periods: "Periods", open: "Offer stays open",
    send: "Pay the bond and offer", done: "Offered. You can take it back until the other side signs.", same: "Both cards are the same.", bad: "That is not a treaty card.",
    cap: (max: string) => `Each bond is at most ${max}.`,
  },
  sign: {
    tab: "3. Sign", intro: "Check the offer against both cards before you pay your bond.",
    id: "Treaty ID", check: "Check the offer", match: "Both cards match this offer.", noMatch: "The cards do not match this offer. Do not sign it.",
    notOpen: "This treaty is not open for signing.", send: "Pay the bond and sign", done: "Signed. The first period runs now.",
  },
  manage: {
    tab: "Manage", intro: "Your Helm sends the proofs. Anyone can settle a treaty that is due.",
    withdrawOffer: "Take back the offer", withdrawn: "Offer taken back. Withdraw your bond below.", settle: "Settle", settled: "Settled. Each side can withdraw what it is owed.",
    end: "Agree to end it", ended: "Noted. It ends when the other side agrees too.", withdraw: "Withdraw what I am owed", paid: "Paid to your wallet.",
  },
} as const;

export const herdCopy = {
  title: "Herd Immunity",
  line: "When an agent is cut, its owner can report which part failed. Every other owner can then prove that their agent does not use it, without showing what it does use.",
  soon,
  season: (n: number, until: string) => `Season ${n}, until ${until}. A new season starts with an empty list.`,
  list: "Reported components",
  empty: "Nothing is reported this season.",
  cols: { component: "Fingerprint", owners: "Owners", state: "State", agent: "Agent", sealed: "Manifest sealed", proof: "Last proof" },
  listed: "On the list", pending: (n: number) => `Needs ${n} more`,
  agents: "Agents with a sealed manifest", noAgents: "No agent has sealed a manifest yet.",
  immune: "Immune to the current list", notShown: "Not shown", never: "None",
  notShownNote: "Not shown means only that there is no proof for the list as it is now.",
  kinds: { model: "Model", prompt: "Prompt", tool: "Tool", data: "Data source" },
  check: {
    title: "Check a component", intro: "Nothing is sent. The name is turned into a fingerprint in this browser.", kind: "Kind", name: "Name and version", go: "Check",
    yes: (n: number) => `On the list. ${n} owners reported it.`, some: "Reported by one owner, not on the list.", no: "Not reported this season.", example: "Fill in the example",
  },
  limits: "Owners state their own components, and nothing checks that a manifest is true. On the list means reported by at least two owners, not proven harmful: two wallets with a Lease each could list a harmless part for a season. No entry can be removed early. Guessing a name is enough to test it against the list.",
  actions: "Protect an agent",
  seal: {
    tab: "Seal", intro: "Name up to 8 parts of your agent. Only one hash goes onchain.", agent: "Agent to protect", part: (n: number) => `Part ${n}`, more: "Add a part",
    make: "Build the manifest", file: "Save the manifest file", fileNote: "Keep the file private. You need it to prove immunity and to report after a Cut. Nobody can restore it.",
    send: "Seal the manifest", done: "Sealed. A report after a Cut counts once this is a day old.",
  },
  prove: {
    tab: "Prove", intro: "Your browser proves that no part of the manifest is on the current list. If one is, nothing is sent.",
    load: "Manifest file", send: "Build the proof and send it", done: "This agent shows as immune to the current list.", bad: "That is not a manifest file.",
  },
  report: {
    tab: "Report", intro: "For an agent you cut. You open one part of its manifest, and only that part becomes public.", part: "The part that failed",
    send: "Report this part", done: "Reported. It enters the list when a second owner reports it too.", none: "Load the manifest file first.",
  },
} as const;

export const unwindCopy = {
  title: "Silent Unwind",
  line: "Orders set off by the same price meet in the same 60 second batch. Sellers and buyers are matched there at the oracle price, and only the rest reaches the pool.",
  how: "An order that fires on a price epoch trades in batch floor(opened at / 60) + 3. Every Helm works this out alone, so nobody has to send a message, and a Helm that is late trades at once.",
  turnOn: "Turn it on with",
  table: "What met in recent batches",
  empty: "No settled batch yet.",
  cols: { batch: "Batch", trades: "Trades", traded: "Traded", pool: "Reached the pool", met: "Met inside" },
  total: "Met inside the batch", totalSub: (n: number) => `Of all value traded in the last ${n} settled ${n === 1 ? "batch" : "batches"}`,
  poolKpi: "Reached the pool", poolSub: "The rest, traded on Uniswap",
  next: "Next shared batch", nextSub: "If a price epoch opened now",
  limits: "Waiting delays a stop by 2 to 4 minutes, and the price can move in that time. Orders meet only when others trade the other way in the same batch. Batch totals and trade sizes stay public. The figures count every trade in the batch, not only fired orders.",
} as const;
