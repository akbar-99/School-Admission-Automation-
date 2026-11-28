// PostgREST sends an .in() list inside the request URL, and the server
// rejects URLs over about 8 KB with "URI too long", which is roughly 200
// UUIDs. Supabase returns that as an error rather than throwing, so a page
// that only reads `data` quietly shows nothing. This splits the list and
// runs the query once per chunk, in parallel, then joins the rows.
export async function selectInChunks<T>(
  ids: readonly string[],
  query: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  chunkSize = 100,
): Promise<T[]> {
  const unique = Array.from(new Set(ids));
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += chunkSize) chunks.push(unique.slice(i, i + chunkSize));
  const results = await Promise.all(chunks.map((chunk) => query(chunk)));
  const rows: T[] = [];
  for (const { data, error } of results) {
    if (error) console.error("[supabase] chunked .in() query failed:", error.message);
    if (data) rows.push(...data);
  }
  return rows;
}
