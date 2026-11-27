// India · Meera Sarees (Surat). One evening after the lives: 15 WhatsApp chats, each started from a live.
// Times: virtual ms (UI day = 300 s virtual ≈ 8 shop hours, so 6 s ≈ 10 shop minutes). pauseMs = delay BEFORE the step.
// Every money story appears once (story tag); Pooja and Sunita just ask and leave, like most real chats.
import type { Scenario } from "../script-types.ts"
import { askDelivery, askPolicy, askRefund, askStock, pay, say, sendLiveScreenshot, sendPaymentScreenshot, sendPhoto, wait } from "../script-types.ts"

/** How the bank / UPI app prints each payer (feeds bank credits; I1: `bankPayerName[id] ?? name`). */
export const bankPayerName: Record<string, string> = {
  "chat-anjali": "ANJALI SHARMA",
  "chat-shalini": "GUPTA SHALINI",
  "chat-rekha": "REKHA IYER", // never used: her payment doesn't exist
  "chat-divya": "DIVYA REDDY K",
  "chat-lakshmi": "LAKSHMI N",
  "chat-meenakshi": "MEENAKSHI D",
  "chat-farah": "FARAH KHAN",
  "chat-harpreet": "HARPREET KAUR",
  "chat-ritu": "RITU JOSHI",
  "chat-priyanka": "PRIYANKA SINGH",
  "chat-swati": "SWATI KULKARNI",
}

const scenario: Scenario = {
  market: "in",
  customers: [
    {
      // Happy path, pays with the link. Asks everything a real buyer asks before a ₹8.5k saree.
      id: "chat-anjali", name: "Anjali Sharma", city: "Mumbai", channel: "instagram_live", liveTitle: "Wedding season live · Tue 8 PM",
      arriveAtMs: 0, story: "link_payer",
      steps: [
        sendLiveScreenshot("SAREE-BANARASI", "hi, ye wali saree available hai?"),
        askStock("SAREE-BANARASI", "red one pls. blouse 36 milega? and is it pure silk?", { colour: "Ruby red", size: "blouse 36", pauseMs: 6_000 }),
        askPolicy("quality", "silk mark tag bhi hai?", 5_000),
        askDelivery("400053", "delivery to Andheri west 400053? how many days", 7_000),
        say("ok perfect. book it, ruby red with blouse 36", 8_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid on the link 👍", pauseMs: 9_000 }),
      ],
    },
    {
      // Asks for a sold-out colour, hesitates on the alternative, leaves.
      id: "chat-pooja", name: "Pooja Patel", city: "Ahmedabad", channel: "facebook_live", liveTitle: "Under ₹2000 live · Wed 8 PM",
      arriveAtMs: 15_000,
      steps: [
        sendLiveScreenshot("SAREE-GEORGETTE", "Hello mam this one in mint colour?"),
        askStock("SAREE-GEORGETTE", "mint nahi hai?? ok what colours are there", { colour: "Mint", pauseMs: 7_000 }),
        askDelivery("380015", "and to 380015 ahmedabad charges?", 8_000),
        askPolicy("cod", "COD hai?", 4_000),
        say("ok will think and tell. peach is bit too light for me", 12_000),
      ],
    },
    {
      // Fake UPI screenshot: the money never reaches the bank; nothing ships.
      id: "chat-rekha", name: "Rekha Iyer", city: "Chennai", channel: "youtube_live", liveTitle: "Party wear live · Fri 8 PM",
      arriveAtMs: 30_000, story: "fake_screenshot",
      steps: [
        sendLiveScreenshot("SAREE-CHIFFON", "black chiffon with the sequin border. price?"),
        askDelivery("600020", "chennai adyar 600020, can it come by saturday? function on sunday", 6_000),
        say("ok take it, black. sending payment", 7_000),
        sendPaymentScreenshot({ ref: "UTR 412398765432", amount: "due", fake: true, text: "paid by gpay, see screenshot. pls dispatch today itself", pauseMs: 6_000 }),
        say("hello?? dispatched or not", 18_000),
      ],
    },
    {
      // Underpays by a typo (₹13,008 for ₹13,098 incl. delivery), Front desk asks for the rest, she tops up.
      id: "chat-divya", name: "Divya Reddy", city: "Hyderabad", channel: "instagram_live", liveTitle: "Wedding season live · Tue 8 PM",
      arriveAtMs: 45_000, story: "underpay_topup",
      steps: [
        sendLiveScreenshot("SAREE-KANJEEVARAM", "Hi! the peacock blue kanjeevaram from yesterday's live, still there?"),
        askStock("SAREE-KANJEEVARAM", "peacock blue, blouse 38 stitched possible?", { colour: "Peacock blue", size: "blouse 38", pauseMs: 6_000 }),
        askPolicy("quality", "is it original kanchipuram silk or mix", 6_000),
        askDelivery("500034", "banjara hills 500034 delivery days?", 5_000),
        say("ok confirm it pls, peacock blue, blouse 38", 7_000),
        pay({ method: "bank_transfer", amount: 1_300_800, withRef: true, text: "Sent by NEFT with the order number", pauseMs: 9_000 }),
        // Front desk asks for the missing amount in between.
        pay({ method: "bank_transfer", amount: "rest", withRef: true, text: "oh no typed 13008 🙈 sending the balance now", pauseMs: 12_000 }),
      ],
    },
    {
      // Returns after delivery: local Surat customer, same-day delivery, colour not as bright as on the live.
      id: "chat-harpreet", name: "Harpreet Kaur", city: "Surat", channel: "instagram_live", liveTitle: "Kurta sets restock · Sat 6 PM",
      arriveAtMs: 55_000, story: "refund_after_ship",
      steps: [
        sendLiveScreenshot("KURTA-CHIKANKARI", "sat satsriakal ji, white chikankari kurta in M?"),
        askStock("KURTA-CHIKANKARI", "white, size M", { colour: "White", size: "M", pauseMs: 5_000 }),
        askDelivery("395007", "I'm in Vesu 395007, today possible?", 6_000),
        askPolicy("returns", "if size doesn't fit can I return?", 5_000),
        say("ok order it, white M", 5_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "scanned the UPI QR and paid", pauseMs: 6_000 }),
        wait(70_000),
        sendPhoto("KURTA-CHIKANKARI", "got the kurta. but its more cream than white?? in live it looked pure white"),
        askRefund("I want to return it pls. tag is still on, not worn", 6_000),
      ],
    },
    {
      // Split payment: half now by bank transfer, the rest later by the link (COD not available to Kochi).
      id: "chat-lakshmi", name: "Lakshmi Nair", city: "Kochi", channel: "youtube_live", liveTitle: "Bridal special · Sun 7 PM",
      arriveAtMs: 75_000, story: "split_payment",
      steps: [
        sendLiveScreenshot("LEHENGA-BRIDAL", "Hi, my daughter liked this lehenga. maroon one available?"),
        askStock("LEHENGA-BRIDAL", "size M in maroon?", { colour: "Maroon", size: "M", pauseMs: 7_000 }),
        askDelivery("682016", "delivery to kochi 682016? how many days", 6_000),
        askPolicy("cod", "cash on delivery possible? its big amount", 5_000),
        say("ok. can I pay half now and half before dispatch? please book maroon M", 8_000),
        pay({ method: "bank_transfer", amount: "half", withRef: true, text: "sent half by IMPS, order number in remarks", pauseMs: 9_000 }),
        pay({ method: "link", amount: "rest", withRef: true, text: "paid the balance on the link. please send fast", pauseMs: 30_000 }),
      ],
    },
    {
      // Unreferenced transfer: same amount as Shalini's open order, no order number → the owner decides.
      id: "chat-meenakshi", name: "Meenakshi Das", city: "Kolkata", channel: "facebook_live", liveTitle: "Under ₹2000 live · Wed 8 PM",
      arriveAtMs: 95_000, story: "unreferenced_transfer",
      steps: [
        sendLiveScreenshot("SAREE-COTTON-TANT", "nomoskar. white red border tant saree, available?"),
        askPolicy("quality", "is it real handloom? I wear daily so cotton should be good", 6_000),
        askDelivery("700029", "kolkata 700029, days?", 5_000),
        say("ok book it, white with red border", 6_000),
        pay({ method: "bank_transfer", amount: "due", withRef: false, text: "done, transferred from my SBI account", pauseMs: 14_000 }),
      ],
    },
    {
      // Same saree, same price, still unpaid when Meenakshi's transfer lands (the look-alike). Then pays by UPI QR.
      id: "chat-shalini", name: "Shalini Gupta", city: "Pune", channel: "facebook_live", liveTitle: "Under ₹2000 live · Wed 8 PM",
      arriveAtMs: 100_000, story: "qr_payer",
      steps: [
        sendLiveScreenshot("SAREE-COTTON-TANT", "hii this tant saree in mustard?"),
        askDelivery("411038", "pune kothrud 411038 kitne din", 6_000),
        say("ok order kar do mustard one. will pay in evening", 6_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "paid with UPI QR now", pauseMs: 45_000 }),
      ],
    },
    {
      // COD depends on the zone: yes for her (Bengaluru metro), no for her mother in Patna (prepaid only). Leaves to decide.
      id: "chat-deepa", name: "Deepa Menon", city: "Bengaluru", channel: "instagram_live", liveTitle: "Wedding season live · Tue 8 PM",
      arriveAtMs: 20_000,
      steps: [
        sendLiveScreenshot("SAREE-CHANDERI", "hi, this chanderi in lemon yellow?"),
        askPolicy("cod", "is COD possible? I'm in Bengaluru 560034", 6_000),
        askPolicy("cod", "and my mother is in Patna 800001, COD there also? want to gift her one", 7_000),
        say("ok then prepaid for her. will think and tell tonight 🙏", 8_000),
      ],
    },
    {
      // Wholesale: a shop owner wants 25 pieces for resale → the owner sets trade prices; the bot never discounts or books.
      id: "chat-nisha", name: "Nisha Agarwal", city: "Lucknow", channel: "facebook_live", liveTitle: "Under ₹2000 live · Wed 8 PM",
      arriveAtMs: 40_000, story: "wholesale",
      steps: [
        sendLiveScreenshot("SAREE-COTTON-TANT", "namaste, these tant sarees from the live"),
        askStock("SAREE-COTTON-TANT", "which colours do you have in stock?", { pauseMs: 6_000 }),
        say("I have a small saree shop in Lucknow. need 25 pieces for resale, assorted colours. wholesale rate kya hoga?", 7_000),
      ],
    },
    {
      // Exchange for a size: kurta set delivered, S too tight → Care offers an exchange, Stock checks M, owner arranges pickup.
      id: "chat-ritu", name: "Ritu Joshi", city: "Pune", channel: "instagram_live", liveTitle: "Kurta sets restock · Sat 6 PM",
      arriveAtMs: 65_000, story: "exchange_size",
      steps: [
        sendLiveScreenshot("KURTA-SET", "hi! this kurta set in rose pink?"),
        askStock("KURTA-SET", "rose pink in S?", { colour: "Rose pink", size: "S", pauseMs: 6_000 }),
        askDelivery("411004", "pune 411004, kitne din?", 5_000),
        say("ok order it, rose pink S", 6_000),
        pay({ method: "ips_qr", amount: "due", withRef: true, text: "paid by UPI QR", pauseMs: 6_000 }),
        wait(60_000),
        sendPhoto("KURTA-SET", "received 😊 looks lovely but S is too tight at the chest"),
        say("can I exchange it for M?", 6_000),
      ],
    },
    {
      // Pays twice by mistake (link tapped again): the extra is never booked to her order; Payments holds it for the owner.
      id: "chat-priyanka", name: "Priyanka Singh", city: "Mumbai", channel: "youtube_live", liveTitle: "Office wear live · Thu 8 PM",
      arriveAtMs: 85_000, story: "paid_twice",
      steps: [
        sendLiveScreenshot("SAREE-LINEN", "hi this linen saree in olive?"),
        askStock("SAREE-LINEN", "olive one available? for office wear", { colour: "Olive", pauseMs: 6_000 }),
        askDelivery("400050", "bandra 400050 delivery?", 5_000),
        say("ok book it, olive", 6_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid 👍", pauseMs: 6_000 }),
        pay({ method: "link", amount: "repeat", withRef: true, text: "arre, I think I paid twice 🙈 the link took the money again", pauseMs: 10_000 }),
      ],
    },
    {
      // Sold-out colour → books the alternative, then asks for a GST invoice: Accounts answers with sale + GST = total.
      id: "chat-swati", name: "Swati Kulkarni", city: "Ahmedabad", channel: "facebook_live", liveTitle: "Under ₹2000 live · Wed 8 PM",
      arriveAtMs: 115_000, story: "tax_invoice",
      steps: [
        sendLiveScreenshot("SAREE-GEORGETTE", "hello, this georgette in mint?"),
        askStock("SAREE-GEORGETTE", "mint please, for my cousin's sangeet", { colour: "Mint", pauseMs: 6_000 }),
        askDelivery("380009", "navrangpura 380009 delivery?", 5_000),
        say("ok then lavender. book it", 7_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid on the link", pauseMs: 6_000 }),
        say("thank you! can you send a GST invoice? I run a small boutique, need it for my accounts", 8_000),
      ],
    },
    {
      // Refund before dispatch: pays, then cancels within minutes; the Dispatch check must hold the parcel.
      id: "chat-farah", name: "Farah Khan", city: "Delhi", channel: "youtube_live", liveTitle: "Haldi & mehendi special · Sun 7 PM",
      arriveAtMs: 130_000, story: "refund_before_ship",
      steps: [
        sendLiveScreenshot("SAREE-ORGANZA", "salaam, the blush pink organza for my sister's haldi, kitne left?"),
        askStock("SAREE-ORGANZA", "blush pink, unstitched blouse is fine", { colour: "Blush pink", size: "unstitched", pauseMs: 6_000 }),
        askPolicy("exchange", "if colour doesnt match the live can we exchange?", 5_000),
        askDelivery("110025", "delhi 110025", 5_000),
        say("ok take it, blush pink", 6_000),
        pay({ method: "link", amount: "due", withRef: true, text: "paid", pauseMs: 6_000 }),
        askRefund("sorry sorry, my sister already bought one 🙏 please cancel and refund, don't send", 0),
      ],
    },
    {
      // Price shock, leaves.
      id: "chat-sunita", name: "Sunita Verma", city: "Jaipur", channel: "instagram_live", liveTitle: "Wedding season live · Tue 8 PM",
      arriveAtMs: 160_000,
      steps: [
        sendLiveScreenshot("SAREE-KANJEEVARAM", "price of this one?"),
        askStock("SAREE-KANJEEVARAM", "the rani pink one", { colour: "Rani pink", pauseMs: 6_000 }),
        askDelivery("302001", "jaipur delivery?", 5_000),
        say("too expensive for me 😅 any discount?", 8_000),
        say("ok will think. thank you", 10_000),
      ],
    },
  ],
}

export default scenario
