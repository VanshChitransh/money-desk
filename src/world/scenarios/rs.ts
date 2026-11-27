// Serbia · Lana Moda (Beograd), women's boutique selling on Instagram / Facebook / YouTube lives. 15 WhatsApp chats.
// Times: virtual ms (UI day = 300 s virtual ≈ 8 shop hours). pauseMs = delay BEFORE the step. Casual English with a few
// Serbian words ("Zdravo", "hvala", "super"). Milica and Petar just ask and leave.
import type { Scenario } from "../script-types.ts"
import { askDelivery, askPolicy, askRefund, askStock, pay, say, sendLiveScreenshot, sendPaymentScreenshot, sendPhoto, wait } from "../script-types.ts"

/** How the bank statement prints each payer (I1: `bankPayerName[id] ?? name`). */
export const bankPayerName: Record<string, string> = {
  "chat-jelena": "JELENA STOJANOVIC",
  "chat-ana": "ANA MARKOVIĆ",
  "chat-marko": "MARKO NIKOLIC", // never used: his payment doesn't exist
  "chat-ivana": "IVANA PETROVIĆ PR",
  "chat-teodora": "TEODORA RISTIĆ",
  "chat-nina": "N. JOVANOVIĆ",
  "chat-sara": "SARA KOVAČEVIĆ",
  "chat-dragana": "DRAGANA LUKIC",
  "chat-katarina": "KATARINA PAVLOVIC",
  "chat-milena": "MILENA POPOVIĆ",
  "chat-tamara": "TAMARA SIMIC",
}

const scenario: Scenario = {
  market: "rs",
  customers: [
    {
      id: "chat-jelena", name: "Jelena Stojanović", city: "Novi Sad", channel: "instagram_live", liveTitle: "Autumn collection live · Tue 8 PM",
      arriveAtMs: 0, story: "link_payer",
      steps: [
        sendLiveScreenshot("DRESS-MIDI", "Zdravo! is this dress still available?"),
        askStock("DRESS-MIDI", "navy dots in M? is it see-through?", { colour: "Navy dots", size: "M", pauseMs: 6_000 }),
        askPolicy("quality", "what fabric is it? looked silky on the live", 5_000),
        askDelivery("21000", "shipping to Novi Sad 21000, how many days?", 6_000),
        say("super, order it please. navy dots, M", 7_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid with the link, hvala!", pauseMs: 8_000 }),
      ],
    },
    {
      // Sold-out colour, leaves.
      id: "chat-milica", name: "Milica Ilić", city: "Niš", channel: "facebook_live", liveTitle: "Knitwear live · Wed 8 PM",
      arriveAtMs: 15_000,
      steps: [
        sendLiveScreenshot("CARDIGAN-KNIT", "hi, the mustard cardigan from the live?"),
        askStock("CARDIGAN-KNIT", "only mustard, I have cream already", { colour: "Mustard", pauseMs: 7_000 }),
        say("šteta. let me know when mustard is back pls", 9_000),
      ],
    },
    {
      // Fake bank-app screenshot: no money ever arrives.
      id: "chat-marko", name: "Marko Nikolić", city: "Kragujevac", channel: "instagram_live", liveTitle: "Gift ideas · Thu 8 PM",
      arriveAtMs: 30_000, story: "fake_screenshot",
      steps: [
        sendLiveScreenshot("SCARF-SILK", "Hello, gift for my girlfriend. this scarf in bordo?"),
        askDelivery("34000", "Kragujevac, can it come by friday?", 6_000),
        say("ok take it, bordo", 5_000),
        sendPaymentScreenshot({ ref: "RF 97 1520 4471", amount: "due", fake: true, text: "Paid from my bank app, here's the screenshot. Please ship today!", pauseMs: 7_000 }),
        say("did you send it?", 18_000),
      ],
    },
    {
      // Underpays (14.900 for 14.990), asked, tops up.
      id: "chat-ivana", name: "Ivana Petrović", city: "Beograd", channel: "instagram_live", liveTitle: "Autumn collection live · Tue 8 PM",
      arriveAtMs: 45_000, story: "underpay_topup",
      steps: [
        sendLiveScreenshot("COAT-WOOL", "Zdravo, camel coat in S?"),
        askStock("COAT-WOOL", "camel, S", { colour: "Camel", size: "S", pauseMs: 5_000 }),
        askPolicy("quality", "how much wool is it? is it warm enough for january", 6_000),
        askDelivery("11070", "Novi Beograd 11070", 5_000),
        say("ok confirm it, camel S", 6_000),
        pay({ method: "bank_transfer", amount: 1_490_000, withRef: true, text: "sent by e-banking with the order number", pauseMs: 9_000 }),
        // Front desk asks for the missing 90 RSD in between.
        pay({ method: "bank_transfer", amount: "rest", withRef: true, text: "ajme, typed 14.900 😅 sending the rest", pauseMs: 12_000 }),
      ],
    },
    {
      // Return after delivery: same-day courier in Beograd, size too small.
      id: "chat-dragana", name: "Dragana Lukić", city: "Beograd", channel: "youtube_live", liveTitle: "Handmade Sunday · Sun 7 PM",
      arriveAtMs: 55_000, story: "refund_after_ship",
      steps: [
        sendLiveScreenshot("BLOUSE-VEZ", "this embroidered blouse, white with red, size S?"),
        askStock("BLOUSE-VEZ", "white with red, S", { colour: "White with red", size: "S", pauseMs: 5_000 }),
        askDelivery("11000", "I'm in Beograd 11000, today?", 5_000),
        askPolicy("returns", "can I return if it doesn't fit?", 5_000),
        say("ok order it", 5_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "paid with IPS QR", pauseMs: 6_000 }),
        wait(70_000),
        sendPhoto("BLOUSE-VEZ", "got it, beautiful work but S is too tight on the shoulders"),
        askRefund("I'd like to return it and get the money back. tag still on", 6_000),
      ],
    },
    {
      // Split payment: half now, rest a bit later.
      id: "chat-teodora", name: "Teodora Ristić", city: "Subotica", channel: "instagram_live", liveTitle: "New Year's party edit · Fri 8 PM",
      arriveAtMs: 75_000, story: "split_payment",
      steps: [
        sendLiveScreenshot("DRESS-SEQUIN", "the gold sequin dress!! is it still there"),
        askStock("DRESS-SEQUIN", "gold in M?", { colour: "Gold", size: "M", pauseMs: 6_000 }),
        askDelivery("24000", "Subotica 24000, how much is shipping", 6_000),
        askPolicy("cod", "can I pay pouzećem (cash on delivery)?", 5_000),
        say("actually I'll pay now, half today and half on friday when I get salary, ok? book it gold M", 8_000),
        pay({ method: "bank_transfer", amount: "half", withRef: true, text: "half sent, order number in the description", pauseMs: 8_000 }),
        pay({ method: "link", amount: "rest", withRef: true, text: "and the rest on the link. hvala!", pauseMs: 30_000 }),
      ],
    },
    {
      // Unreferenced transfer with the same amount as Ana's open order → owner decides.
      id: "chat-nina", name: "Nina Jovanović", city: "Čačak", channel: "facebook_live", liveTitle: "Gift ideas · Thu 8 PM",
      arriveAtMs: 95_000, story: "unreferenced_transfer",
      steps: [
        sendLiveScreenshot("SCARF-WOOL", "Hi! red check scarf, available?"),
        askPolicy("quality", "is it itchy? for my mom", 6_000),
        askDelivery("32000", "Čačak 32000", 5_000),
        say("ok order it, red check", 6_000),
        pay({ method: "bank_transfer", amount: "due", withRef: false, text: "Paid by bank transfer! forgot to write the code, sorry", pauseMs: 14_000 }),
      ],
    },
    {
      // Same scarf, same price, unpaid when Nina's transfer lands; pays with IPS QR later.
      id: "chat-ana", name: "Ana Marković", city: "Kraljevo", channel: "facebook_live", liveTitle: "Gift ideas · Thu 8 PM",
      arriveAtMs: 100_000, story: "qr_payer",
      steps: [
        sendLiveScreenshot("SCARF-WOOL", "zdravo, grey check one?"),
        askDelivery("36000", "Kraljevo 36000 days?", 6_000),
        say("ok order it grey check, I'll pay tonight", 6_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "scanned the IPS QR, paid", pauseMs: 45_000 }),
      ],
    },
    {
      // COD question for two places: pouzećem works everywhere in Serbia (+ courier fee); leaves to decide.
      id: "chat-jovana", name: "Jovana Đorđević", city: "Niš", channel: "instagram_live", liveTitle: "Knitwear live · Wed 8 PM",
      arriveAtMs: 20_000,
      steps: [
        sendLiveScreenshot("DRESS-KNIT", "zdravo, the camel knit dress?"),
        askPolicy("cod", "can I pay pouzećem? I'm in Niš 18000", 6_000),
        askPolicy("cod", "and to Užice 31000 for my sister, cash on delivery there too?", 7_000),
        say("super, will think and tell you tonight, hvala", 8_000),
      ],
    },
    {
      // Wholesale: shop owner wants 15 scarves for resale → owner handoff, no discount, no order.
      id: "chat-biljana", name: "Biljana Stanković", city: "Zrenjanin", channel: "facebook_live", liveTitle: "Gift ideas · Thu 8 PM",
      arriveAtMs: 40_000, story: "wholesale",
      steps: [
        sendLiveScreenshot("SCARF-SILK", "hello, the silk scarves from the live"),
        askStock("SCARF-SILK", "which colours do you have in stock?", { pauseMs: 6_000 }),
        say("I have a small shop in Zrenjanin, need 15 komada for resale. what's your wholesale price?", 7_000),
      ],
    },
    {
      // Exchange for a size: linen dress delivered, S too tight → Care offers exchange, Stock checks M, owner arranges it.
      id: "chat-katarina", name: "Katarina Pavlović", city: "Novi Sad", channel: "instagram_live", liveTitle: "Autumn collection live · Tue 8 PM",
      arriveAtMs: 65_000, story: "exchange_size",
      steps: [
        sendLiveScreenshot("DRESS-LINEN", "hi! blue stripe linen dress in S?"),
        askStock("DRESS-LINEN", "blue stripe, S", { colour: "Blue stripe", size: "S", pauseMs: 6_000 }),
        askDelivery("21000", "Novi Sad 21000, days?", 5_000),
        say("ok order it, blue stripe S", 6_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid with the link", pauseMs: 6_000 }),
        wait(60_000),
        sendPhoto("DRESS-LINEN", "stiglo 😊 love the fabric but S is too tight at the waist"),
        say("can I exchange it for M?", 6_000),
      ],
    },
    {
      // Pays twice by mistake: the second link payment is held for the owner, never booked to the order.
      id: "chat-milena", name: "Milena Popović", city: "Beograd", channel: "youtube_live", liveTitle: "Office edit · Thu 8 PM",
      arriveAtMs: 85_000, story: "paid_twice",
      steps: [
        sendLiveScreenshot("BLOUSE-SILK", "the silk blouse in navy?"),
        askStock("BLOUSE-SILK", "navy in M?", { colour: "Navy", size: "M", pauseMs: 6_000 }),
        askDelivery("11000", "Beograd 11000, today?", 5_000),
        say("ok order it, navy M", 6_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid, hvala", pauseMs: 6_000 }),
        pay({ method: "link", amount: "repeat", withRef: true, text: "joj, I think I paid twice 🙈 the link charged me again", pauseMs: 10_000 }),
      ],
    },
    {
      // Sold-out colour → books the alternative, then wants a račun with PDV for her company: Accounts answers.
      id: "chat-tamara", name: "Tamara Simić", city: "Šabac", channel: "instagram_live", liveTitle: "Autumn collection live · Tue 8 PM",
      arriveAtMs: 115_000, story: "tax_invoice",
      steps: [
        sendLiveScreenshot("DRESS-MIDI", "zdravo! this midi dress in red dots?"),
        askStock("DRESS-MIDI", "red dots in M?", { colour: "Red dots", size: "M", pauseMs: 6_000 }),
        askDelivery("15000", "Šabac 15000?", 5_000),
        say("ok emerald then, M. order it", 7_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "paid with IPS QR", pauseMs: 6_000 }),
        say("hvala! can I get a račun with PDV? it's for my company", 8_000),
      ],
    },
    {
      // Refund before dispatch: last piece, pays, cancels immediately.
      id: "chat-sara", name: "Sara Kovačević", city: "Beograd", channel: "instagram_live", liveTitle: "New Year's party edit · Fri 8 PM",
      arriveAtMs: 130_000, story: "refund_before_ship",
      steps: [
        sendLiveScreenshot("DRESS-SATIN", "the bordo satin dress, is there M?"),
        askStock("DRESS-SATIN", "bordo M", { colour: "Bordo", size: "M", pauseMs: 6_000 }),
        askPolicy("exchange", "if the colour is different from the live can I exchange?", 5_000),
        askDelivery("11000", "Beograd, Vračar 11000", 5_000),
        say("ok take it, bordo M", 5_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid", pauseMs: 6_000 }),
        askRefund("joj sorry, my sister just gave me hers 🙈 please cancel and refund, don't send it", 0),
      ],
    },
    {
      // Price shock, leaves.
      id: "chat-petar", name: "Petar Popović", city: "Valjevo", channel: "instagram_live", liveTitle: "Autumn collection live · Tue 8 PM",
      arriveAtMs: 160_000,
      steps: [
        sendLiveScreenshot("COAT-TRENCH", "how much is this trench? for my wife"),
        askStock("COAT-TRENCH", "beige, M", { colour: "Beige", size: "M", pauseMs: 6_000 }),
        askDelivery("14000", "Valjevo 14000?", 5_000),
        say("hmm a bit much for me right now. will think, hvala", 9_000),
      ],
    },
  ],
}

export default scenario
