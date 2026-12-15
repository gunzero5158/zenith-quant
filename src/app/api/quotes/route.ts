import { NextResponse } from "next/server";
import { generateMockCandles } from "@/lib/analysis/mockData";
import { fetchSingleQuote } from "@/lib/analysis/quoteService";

const MAX_SYMBOLS_PER_REQUEST = 25;
const QUOTE_FETCH_CONCURRENCY = 5;
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbolsParam = searchParams.get("symbols");
    if (!symbolsParam) {
      return NextResponse.json({ error: "Missing symbols parameter" }, { status: 400 });
    }

    const symbols = symbolsParam.split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
    if (symbols.length > MAX_SYMBOLS_PER_REQUEST) {
      return NextResponse.json(
        { error: `Too many symbols: ${symbols.length} (max ${MAX_SYMBOLS_PER_REQUEST})` },
        { status: 400 }
      );
    }

    const quotes: Record<string, { price: number; change: number; dataSource: string; isMock?: true }> = {};

    let nextSymbolIndex = 0;
    const workers = Array.from(
      { length: Math.min(QUOTE_FETCH_CONCURRENCY, symbols.length) },
      async () => {
        while (nextSymbolIndex < symbols.length) {
          const sym = symbols[nextSymbolIndex++];
          try {
            const quote = await fetchSingleQuote(sym);
            quotes[sym] = {
              price: quote.price,
              change: quote.change,
              dataSource: quote.source,
            };
          } catch (e) {
            console.error(`Error fetching quote for ${sym}:`, e);
            const mock = generateMockCandles(sym, 10, false);
            quotes[sym] = {
              price: mock.price,
              change: mock.changePercent,
              dataSource: "mock",
              isMock: true
            };
          }
        }
      }
    );
    await Promise.allSettled(workers);

    return NextResponse.json({ quotes });
  } catch (error: unknown) {
    console.error("Batch quotes API error:", error);
    return NextResponse.json({ error: getErrorMessage(error) || "Internal Server Error" }, { status: 500 });
  }
}
