/* What a seller can still offer rests on two figures: the LUNC on the address,
   and what its live offers and waiting buyers already need. The second comes from
   the offers service, from the very count that admits an offer (widgets,
   GET /committed), for both pairs. It was worked out here from the lists before,
   and they do not say it all: an offer whose rest is below its smallest part, or
   whose seller is hidden, is in no list and still counts (#146 review 2).

   The two belong together. The count is read before the balance and once more
   after it, and the larger one is taken: a buyer answered in between has left the
   balance and is still in the first, an offer published in between is only in the
   second. So less may be offered for a moment, never more. One of them unread: null, and the screen
   keeps the last two as they were, or shows no Max and publishes nothing.

   n: the order the reads were asked for. A screen that has taken one never goes
   back to an older one, which may only have waited for its list of offers
   (#146 review 3). */
let ASKED = 0;
async function count(me, api){
  try {
    const d = await api('/committed?maker=' + encodeURIComponent(me));
    return d && d.maker === me && /^\d{1,30}$/.test(String(d.committed_lunc)) ? BigInt(d.committed_lunc) : null;
  } catch (e) { return null; }
}
export async function readRoom(me, api, readBalance){
  const n = ++ASKED, first = await count(me, api), b = await readBalance(), last = first === null ? null : await count(me, api);
  return { n, me, balance: BigInt((b && b.balance && b.balance.amount) || '0'), lunc: last === null ? null : first > last ? first : last };
}
export const ROOM_TEXT = 'What this wallet can still offer could not be read, so no offer can be published yet. It is read again every half minute.';
