# Hanamikoji — Rules

A 2-player card game of influence and deduction. Players vie for the favor
of seven geisha over one or more rounds.

## Components

- **7 geisha**, each with a point value:

  | Geisha | A | B | C | D | E | F | G |
  |--------|---|---|---|---|---|---|---|
  | Points | 2 | 2 | 2 | 3 | 3 | 4 | 5 |

- **21-card deck** — each geisha appears in the deck exactly as many times as
  her point value (two copies of A/B/C, three of D/E, four of F, five of G).

- **4 action tokens** per player, each used at most once per round:
  Secret, Discard, Gift, Competition.

## Setup (per round)

1. Shuffle the 21-card deck.
2. Deal **6 cards to each player** (alternating). Both players start with 6.
3. The starting player draws **1 card** from the deck before their first
   action (bringing their hand to 7).
4. The starting player acts first. The role **alternates each round** (Player 1
   starts round 1, Player 2 starts round 2, etc.).

## Actions

On your turn, **draw 1 card** from the deck, then choose one of your remaining
action tokens. GIFT and COMPETITION require the opponent to **respond** before
play continues (the responder also draws 1 card before their next action).

### SECRET

- Remove **1 card** from your hand and place it face-down as your secret.
- Your secret stays hidden until round end, where it counts as 1 influence.
- Mark your Secret token as used.

### DISCARD

- Remove **2 cards** from your hand and place them face-down.
- Discarded cards are out of play — they do **not** count toward influence.
- Mark your Discard token as used.

### GIFT

- Remove **3 cards** from your hand and offer them face-up.
- The opponent must **respond** by choosing one of the three positions (Left,
  Middle, Right):
  - **Chosen card** → opponent's influence.
  - **Remaining 2 cards** → your influence.
- Mark your Gift token as used.

### COMPETITION

- Remove **4 cards** from your hand, split them into **2 pairs**, and place
  them face-up.
- The opponent must **respond** by choosing one pair (Left or Right):
  - **Chosen pair** (2 cards) → opponent's influence.
  - **Remaining pair** (2 cards) → your influence.
- Mark your Competition token as used.

### Turn order

Players alternate turns. Each player **draws 1 card before their action**. GIFT
and COMPETITION insert a mandatory response from the opponent — the opponent
resolves the response on their turn, then continues with their own action (after
drawing 1 card).

## Card economy per round

| Player        | Cards dealt | Draws | Total | Cards played | End hand |
|---------------|-------------|-------|-------|--------------|----------|
| Both players  | 6           | 4     | 10    | 10           | 0        |

Each player plays: SECRET (1) + DISCARD (2) + GIFT (3) + COMPETITION (4) =
10 card slots. Each player draws 4 times (1 before each action). The last
responder does **not** draw (the round ends instead), so both players end with
0 cards and **1 card remains undrawn** in the deck. Total: 12 dealt + 8 drawn =
20 cards used out of 21.

## Round conclusion

When **both players have used all four tokens** and all pending responses are
resolved, the round concludes:

1. **Reveal secrets** — each secret card is added to its owner's influence.
2. **Compare influence** per geisha — whoever has more influence on a geisha
   gains her **favor** (ties retain the previous favor holder).
3. **Score** — each player sums the point values of geisha whose favor they
   hold, and counts how many geisha they control.

Favor is a persistent marker: once held, it persists across rounds until the
opponent out-influences you on that geisha in a future round.

## Winning the game

The game ends immediately at round conclusion if either player meets a win
condition:

- **11+ total points** from held geisha, **or**
- **4+ geisha controlled** (favor held on 4 or more of the 7 geisha).

If neither condition is met, a new round begins: hands, secrets, discards,
influences, and tokens all reset. **Favor is the only thing that carries over.**

## Observations

- Discarded cards and the deck are not visible to either player (hidden
  information).
- Each player sees: their own hand, their own secret, their own discards, all
  public influence/favor/tokens, and the cards offered during Gift/Competition.
- The opponent's hand, secret (before reveal), and discards are hidden.