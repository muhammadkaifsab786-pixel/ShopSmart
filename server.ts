import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { GoogleGenAI, Type } from "@google/genai";
import { PRODUCTS } from "./src/data/products";

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json());

// Lazy-initialize Gemini AI client if credentials are set
let ai: GoogleGenAI | null = null;
function getAIClient(): GoogleGenAI | null {
  if (!ai) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && apiKey !== "MY_GEMINI_API_KEY" && apiKey.trim() !== "") {
      ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            "User-Agent": "aistudio-build",
          },
        },
      });
    }
  }
  return ai;
}

// Local search fallback algorithm
function localSearch(query: string) {
  const q = query.toLowerCase().trim();
  if (!q) {
    return {
      matchedIds: PRODUCTS.map((p) => p.id),
      explanation: "Browse our complete catalog to find the absolute best deals on fashion, affordable electronics, and mobile accessories!",
    };
  }

  // Score products based on query matching
  const scored = PRODUCTS.map((p) => {
    let score = 0;
    const title = p.title.toLowerCase();
    const desc = p.description.toLowerCase();
    const cat = p.category.toLowerCase();
    const specs = Object.entries(p.specs)
      .map(([k, v]) => `${k} ${v}`)
      .join(" ")
      .toLowerCase();
    const features = p.features.join(" ").toLowerCase();

    // Direct phrases or complete match
    if (title.includes(q)) score += 10;
    if (desc.includes(q)) score += 5;
    if (cat.includes(q)) score += 8;

    // Word tokens matching
    const words = q.split(/\s+/).filter((w) => w.length > 2);
    words.forEach((word) => {
      if (title.includes(word)) score += 4;
      if (desc.includes(word)) score += 2;
      if (cat.includes(word)) score += 3;
      if (specs.includes(word)) score += 1;
      if (features.includes(word)) score += 2;
    });

    return { id: p.id, score };
  });

  const filtered = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  const matchedIds = filtered.length > 0 ? filtered.map((f) => f.id) : PRODUCTS.slice(0, 4).map((p) => p.id);

  let explanation = `We analyzed your query for "${query}" using our local search index and matched the most relevant results from our online shopping catalog.`;
  if (filtered.length === 0) {
    explanation = `We couldn't find exact matches for "${query}", but here are some of our best deals and top discount offers in Electronics, Fashion, and Mobile Accessories!`;
  } else if (q.includes("phone") || q.includes("accessory") || q.includes("charging") || q.includes("battery")) {
    explanation = `Based on your request, we highlighted our top-rated mobile accessories and charging devices that offer great value and fast delivery.`;
  } else if (q.includes("headphone") || q.includes("sound") || q.includes("music") || q.includes("electronics") || q.includes("projector")) {
    explanation = `We retrieved our most popular affordable electronics, including high-performance sound gear and smart media devices, backed by secure online shopping.`;
  } else if (q.includes("shirt") || q.includes("hoodie") || q.includes("clothing") || q.includes("wear") || q.includes("watch") || q.includes("fashion")) {
    explanation = `Discover style inspiration from our Fashion Store! These hand-selected items feature premium fabrics and timeless designs with active discount offers.`;
  }

  return { matchedIds, explanation };
}

// API endpoint for retrieving all products
app.get("/api/products", (req, res) => {
  res.json({ success: true, products: PRODUCTS });
});

// API endpoint for AI-powered product search
app.post("/api/search", async (req, res) => {
  const { query } = req.body;
  if (!query || typeof query !== "string") {
    return res.status(400).json({ success: false, error: "Query is required" });
  }

  try {
    const aiClient = getAIClient();
    if (aiClient) {
      const prompt = `You are the intelligent search router and recommendation engine for "ShopSmart", a premium e-commerce platform specializing in Electronics, Fashion, and Mobile Accessories.
The user is searching for: "${query}"

Here are the available products in our catalog:
${JSON.stringify(
  PRODUCTS.map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    category: p.category,
    price: p.price,
    features: p.features,
  }))
)}

Analyze the user's search query and identify the top matching product IDs, ordered by relevance. If there are no exact matches, suggest the closest relevant products. Also generate a helpful, conversational, natural-language AI explanation (1-2 sentences) explaining why these products are recommended to the user (e.g., 'Since you are looking for an affordable audio device, I highly recommend the AuraSound Max Headphones which are currently on sale!').

Return a JSON object conforming to this schema:
{
  "matchedIds": string[], // array of matched product IDs in order of relevance
  "explanation": string // a friendly, human-like, helpful AI explanation of the suggestions matching the search query
}`;

      const response = await aiClient.models.generateContent({
        model: "gemini-3.5-flash",
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              matchedIds: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "Array of matched product IDs in order of relevance",
              },
              explanation: {
                type: Type.STRING,
                description: "Friendly, helpful explanation of the search suggestions matching the user query",
              },
            },
            required: ["matchedIds", "explanation"],
          },
        },
      });

      const text = response.text;
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed && Array.isArray(parsed.matchedIds) && typeof parsed.explanation === "string") {
          return res.json({
            success: true,
            source: "gemini-ai",
            matchedIds: parsed.matchedIds,
            explanation: parsed.explanation,
          });
        }
      }
    }
  } catch (error) {
    console.error("Gemini search failed, falling back to local index:", error);
  }

  // Fallback to local index search if Gemini is unconfigured or errors
  const fallbackResult = localSearch(query);
  return res.json({
    success: true,
    source: "local-search",
    matchedIds: fallbackResult.matchedIds,
    explanation: fallbackResult.explanation,
  });
});

// Dynamic Google Site Verification handler to make Search Console verification work out-of-the-box!
app.get("/google*.html", (req, res) => {
  const filename = path.basename(req.path);
  res.setHeader("Content-Type", "text/html");
  res.send(`google-site-verification: ${filename}`);
});

// Configure Vite middleware in development or static asset serving in production
async function setupVite() {
  if (process.env.NODE_ENV !== "production") {
    console.log("Initializing Vite dev middleware...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("Initializing production static file server...");
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

setupVite();
