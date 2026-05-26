const express = require("express");
const axios = require("axios");
const crypto = require("crypto");

const app = express();

// ==================== CONFIG ====================
const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET || "347a43f9b58631d19705356da68a726b";
const LINE_ACCESS_TOKEN = process.env.LINE_ACCESS_TOKEN || "Qj0GvFO85cdnfSZ51Un7HYsbw8H2mhlPEOM507Zjcgj6pD3ET4+yvduaW6cjA9Ewjw3+MSKpQA7PmoaQArwJIzmXwQkzWB9fqMfHMNSXFCwRLNZ9WypTyhowKXN1T+1iWvn5Uyk7kURpYMJf2NmzHQdB04t89/1O/w1cDnyilFU=";
const SUPABASE_URL = process.env.SUPABASE_URL || "https://auqrsacvvaruvjyahgaf.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF1cXJzYWN2dmFydXZqeWFoZ2FmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4MDA3NDYsImV4cCI6MjA5NTM3Njc0Nn0.bO4mGZVFj1gQpe53tF3irn4mNLFPWKnmFYelT9lKofc";
const ANTHROPIC_KEY = process.env.ANTHROPIC_KEY || "";
// ================================================

const CATEGORIES = {
  food: "🍜 อาหาร",
  transport: "🚗 เดินทาง",
  shopping: "🛍️ ช็อปปิ้ง",
  health: "💊 สุขภาพ",
  entertainment: "🎮 บันเทิง",
  utility: "💡 สาธารณูปโภค",
  education: "📚 การศึกษา",
  other: "📌 อื่นๆ",
};

const MONTHS_TH = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];

// Raw body for LINE signature verification
app.use("/webhook", express.raw({ type: "application/json" }));
app.use(express.json());

// ==================== LINE SIGNATURE ====================
function verifySignature(body, signature) {
  const hash = crypto
    .createHmac("SHA256", LINE_CHANNEL_SECRET)
    .update(body)
    .digest("base64");
  return hash === signature;
}

// ==================== REPLY LINE ====================
async function replyMessage(replyToken, messages) {
  await axios.post(
    "https://api.line.me/v2/bot/message/reply",
    { replyToken, messages: Array.isArray(messages) ? messages : [messages] },
    { headers: { Authorization: `Bearer ${LINE_ACCESS_TOKEN}` } }
  );
}

function textMsg(text) {
  return { type: "text", text };
}

// ==================== GET USER DISPLAY NAME ====================
async function getDisplayName(userId) {
  try {
    const res = await axios.get(`https://api.line.me/v2/bot/profile/${userId}`, {
      headers: { Authorization: `Bearer ${LINE_ACCESS_TOKEN}` },
    });
    return res.data.displayName || "ไม่ทราบชื่อ";
  } catch {
    return "ไม่ทราบชื่อ";
  }
}

// ==================== SUPABASE ====================
async function saveExpense({ groupId, userName, amount, description, category }) {
  const res = await axios.post(
    `${SUPABASE_URL}/rest/v1/expenses`,
    { group_id: groupId, user_name: userName, amount, description, category },
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
    }
  );
  return res.data[0];
}

async function getExpenses(groupId, year, month) {
  const start = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const end = month === 11
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 2).padStart(2, "0")}-01`;

  const res = await axios.get(`${SUPABASE_URL}/rest/v1/expenses`, {
    params: {
      group_id: `eq.${groupId}`,
      created_at: `gte.${start}`,
      and: `(created_at.lt.${end})`,
      order: "created_at.desc",
    },
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
    },
  });
  return res.data;
}

// ==================== AI ANALYZE ====================
async function analyzeText(text) {
  if (!ANTHROPIC_KEY) {
    // Simple regex fallback if no AI key
    const match = text.match(/(\d+(\.\d+)?)/);
    if (match) {
      return { found: true, amount: parseFloat(match[1]), description: text, category: "other" };
    }
    return { found: false };
  }

  const res = await axios.post(
    "https://api.anthropic.com/v1/messages",
    {
      model: "claude-sonnet-4-20250514",
      max_tokens: 500,
      messages: [{
        role: "user",
        content: `วิเคราะห์ข้อความรายจ่ายต่อไปนี้: "${text}"

หมวดหมู่: food, transport, shopping, health, entertainment, utility, education, other

ตอบเป็น JSON เท่านั้น ไม่มี markdown:
{"found":true/false,"amount":ตัวเลข,"description":"รายละเอียด","category":"id"}`,
      }],
    },
    { headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "Content-Type": "application/json" } }
  );

  const raw = res.data.content.map(c => c.text || "").join("").replace(/```json|```/g, "").trim();
  return JSON.parse(raw);
}

async function analyzeImage(imageBase64, mimeType = "image/jpeg") {
  if (!ANTHROPIC_KEY) return { found: false };

  const res = await axios.post(
    "https://api.anthropic.com/v1/messages",
    {
      model: "claude-sonnet-4-20250514",
      max_tokens: 500,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mimeType, data: imageBase64 } },
          {
            type: "text",
            text: `อ่านสลิปการชำระเงินนี้ หมวดหมู่: food, transport, shopping, health, entertainment, utility, education, other
ตอบเป็น JSON เท่านั้น:
{"found":true/false,"amount":ตัวเลข,"description":"รายละเอียด","category":"id"}`,
          },
        ],
      }],
    },
    { headers: { "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "Content-Type": "application/json" } }
  );

  const raw = res.data.content.map(c => c.text || "").join("").replace(/```json|```/g, "").trim();
  return JSON.parse(raw);
}

// ==================== DOWNLOAD IMAGE FROM LINE ====================
async function downloadImage(messageId) {
  const res = await axios.get(`https://api-data.line.me/v2/bot/message/${messageId}/content`, {
    headers: { Authorization: `Bearer ${LINE_ACCESS_TOKEN}` },
    responseType: "arraybuffer",
  });
  return Buffer.from(res.data).toString("base64");
}

// ==================== SUMMARY ====================
function buildSummary(expenses, year, month) {
  if (expenses.length === 0) {
    return `📊 สรุปรายจ่าย ${MONTHS_TH[month]} ${year + 543}\n\nยังไม่มีรายการครับ`;
  }

  const total = expenses.reduce((s, e) => s + parseFloat(e.amount), 0);

  const byCat = {};
  for (const e of expenses) {
    if (!byCat[e.category]) byCat[e.category] = 0;
    byCat[e.category] += parseFloat(e.amount);
  }

  const catLines = Object.entries(byCat)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, amt]) => `${CATEGORIES[cat] || "📌 อื่นๆ"}: ฿${amt.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`)
    .join("\n");

  return `📊 สรุปรายจ่าย ${MONTHS_TH[month]} ${year + 543}
━━━━━━━━━━━━━━
${catLines}
━━━━━━━━━━━━━━
💰 รวมทั้งหมด: ฿${total.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
📝 จำนวน ${expenses.length} รายการ`;
}

// ==================== WEBHOOK ====================
app.post("/webhook", async (req, res) => {
  const signature = req.headers["x-line-signature"];
  if (!verifySignature(req.body, signature)) {
    return res.status(401).send("Invalid signature");
  }

  const body = JSON.parse(req.body.toString());
  res.status(200).send("OK");

  for (const event of body.events || []) {
    const replyToken = event.replyToken;
    const groupId = event.source?.groupId || event.source?.userId || "unknown";
    const userId = event.source?.userId;

    try {
      // ==================== TEXT MESSAGE ====================
      if (event.type === "message" && event.message?.type === "text") {
        const text = event.message.text.trim();

        // สรุปรายจ่าย
        if (text === "สรุป" || text === "/สรุป" || text === "summary") {
          const now = new Date();
          const expenses = await getExpenses(groupId, now.getFullYear(), now.getMonth());
          await replyMessage(replyToken, textMsg(buildSummary(expenses, now.getFullYear(), now.getMonth())));
          continue;
        }

        // สรุปเดือนที่แล้ว
        if (text === "เดือนที่แล้ว" || text === "/เดือนที่แล้ว") {
          const now = new Date();
          let m = now.getMonth() - 1, y = now.getFullYear();
          if (m < 0) { m = 11; y--; }
          const expenses = await getExpenses(groupId, y, m);
          await replyMessage(replyToken, textMsg(buildSummary(expenses, y, m)));
          continue;
        }

        // ช่วยเหลือ
        if (text === "help" || text === "ช่วยด้วย" || text === "/help") {
          await replyMessage(replyToken, textMsg(
            "📖 วิธีใช้งาน\n━━━━━━━━━━━━━━\n✏️ พิมพ์รายจ่าย:\n\"กินข้าว 120\"\n\"น้ำมัน 500\"\n\"ค่าไฟ 800 สาธารณูปโภค\"\n\n📸 ส่งรูปสลิป:\nbot จะอ่านยอดให้อัตโนมัติ\n\n📊 ดูสรุป:\nพิมพ์ \"สรุป\"\nพิมพ์ \"เดือนที่แล้ว\""
          ));
          continue;
        }

        // วิเคราะห์รายจ่าย
        const result = await analyzeText(text);
        if (result.found && result.amount > 0) {
          const userName = await getDisplayName(userId);
          await saveExpense({
            groupId,
            userName,
            amount: result.amount,
            description: result.description,
            category: result.category || "other",
          });
          const cat = CATEGORIES[result.category] || CATEGORIES.other;
          await replyMessage(replyToken, textMsg(
            `✅ บันทึกแล้วครับ!\n👤 ${userName}\n📝 ${result.description}\n💰 ฿${parseFloat(result.amount).toLocaleString("th-TH", { minimumFractionDigits: 2 })}\n${cat}`
          ));
        } else {
          await replyMessage(replyToken, textMsg(
            "ไม่เข้าใจครับ 🤔\nลองพิมพ์แบบนี้:\n\"กินข้าว 120\"\nหรือพิมพ์ \"help\" เพื่อดูวิธีใช้"
          ));
        }
      }

      // ==================== IMAGE MESSAGE (สลิป) ====================
      if (event.type === "message" && event.message?.type === "image") {
        await replyMessage(replyToken, textMsg("กำลังอ่านสลิป... 🔍"));
        const base64 = await downloadImage(event.message.id);
        const result = await analyzeImage(base64);

        if (result.found && result.amount > 0) {
          const userName = await getDisplayName(userId);
          await saveExpense({
            groupId,
            userName,
            amount: result.amount,
            description: result.description,
            category: result.category || "other",
          });
          const cat = CATEGORIES[result.category] || CATEGORIES.other;
          await replyMessage(replyToken, textMsg(
            `✅ อ่านสลิปได้แล้วครับ!\n👤 ${userName}\n📝 ${result.description}\n💰 ฿${parseFloat(result.amount).toLocaleString("th-TH", { minimumFractionDigits: 2 })}\n${cat}`
          ));
        } else {
          await replyMessage(replyToken, textMsg(
            "อ่านสลิปไม่ได้ครับ 😅\nลองพิมพ์รายการแทนได้นะครับ\nเช่น \"ค่าอาหาร 250\""
          ));
        }
      }

    } catch (err) {
      console.error("Error:", err.message);
    }
  }
});

app.get("/", (req, res) => res.send("LINE Bot is running! 🚀"));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
