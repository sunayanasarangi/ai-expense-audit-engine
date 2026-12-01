import {
  expenseSchema,
  type CreateExpenseInput,
} from '../schemas/expense.schema.js';

export async function parseExpenseFromText(
  rawText: string
): Promise<CreateExpenseInput> {
  // 1. Scan anywhere in `rawText` for the first number (e.g., "18.50")
  const amountMatch = rawText.match(/(\d+(?:\.\d{1,2})?)/);
  if (!amountMatch || !amountMatch[1]) {
    throw Object.assign(
      new Error('Could not extract a valid amount from receipt text'),
      { status: 422 }
    );
  }
  const amount = Number(amountMatch[1]);
  // 2. Scan anywhere in `rawText` for category keywords (order doesn't matter)
  const lower = rawText.toLowerCase();
  let category: CreateExpenseInput['category'] = 'Other';
  if (/coffee|lunch|dinner|starbucks|cafe|restaurant|meal/.test(lower)) {
    category = 'Food';
  } else if (/uber|cab|taxi|flight|fuel|train|metro|bus/.test(lower)) {
    category = 'Transportation';
  }

  // 3. Scan anywhere in `rawText` for an optional YYYY-MM-DD date
  const dateMatch = rawText.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  const date = dateMatch ? dateMatch[1] : undefined;

  // 4. Use a clean summary for `title` and check known vendor keywords for `merchant`
  const firstLine = rawText.split('\n')[0]?.trim() ?? 'Parsed Expense';
  const title = firstLine.slice(0, 80);
  const merchantMatch = rawText.match(
    /\b(Starbucks|Uber|Amazon|Swiggy|Zomato)\b/i
  );
  const merchant = merchantMatch ? merchantMatch[1] : undefined;

  return expenseSchema.parse({
    title,
    amount,
    category,
    date,
    merchant,
    notes: 'Parsed via mock extractor',
  });
}
