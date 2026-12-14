import { unstable_cache } from "next/cache";
import PrivateRadar from "./private-radar";
import { PublicRadar } from "./public-radar";
import { isPublicWorkspace } from "@/lib/public-workspace.mjs";
import { feeds, readSource } from "@/lib/public-radar.mjs";

const getFeed = unstable_cache(readSource, ["matrix-public-feed-v1"], { revalidate: 300 });

export default async function RadarPage() {
  if (!isPublicWorkspace()) return <PrivateRadar />;
  const results = await Promise.allSettled(feeds.map(({id}) => getFeed(id)));
  const sources = feeds.map(({id,name,focus}, i) => {
    const r = results[i];
    return {id,name,focus,available:r.status==="fulfilled",
      fetchedAt:r.status==="fulfilled"?r.value.fetchedAt:null,
      count:r.status==="fulfilled"?r.value.items.length:0};
  });
  const items = results.flatMap(r=>r.status==="fulfilled"?r.value.items:[]);
  return <PublicRadar sources={sources} items={items} />;
}
