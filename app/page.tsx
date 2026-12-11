import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { loadIdeas } from "@/agent/ideas";
import { IdeaCards } from "@/components/search/IdeaCards";
import { SearchBox } from "@/components/search/SearchBox";
import { SearchProvider } from "@/components/search/SearchProvider";
import { Skeleton } from "@/components/ui/Skeleton";
import { ACCESS_COOKIE, accessOfSession } from "@/lib/access";
import { pickIdeas } from "@/lib/ideas";
import { savedCards } from "@/lib/savedSearch";
import { loadSnapshots } from "@/agent/snapshotStore";
import { todayIn } from "@/mcp-server/lib/today";

/** The ideas depend on today's month, so they render at request time, not when the app is built. */
async function IdeasForThisMonth() {
  await connection();
  const now = new Date();
  const monthName = now.toLocaleDateString("en-US", { month: "long" });
  const ideas = pickIdeas(loadIdeas(), now.getMonth() + 1);
  // Cards with a saved suggested trip open it (Issue 065). Snapshots start from Honolulu, so it's Honolulu's today.
  const saved = savedCards(ideas, loadSnapshots().values(), todayIn("Pacific/Honolulu", now));
  return <IdeaCards ideas={ideas} monthName={monthName} saved={saved} />;
}

/** The search box, rendered with whether this browser may run live searches (read from its cookie per request). */
async function SearchForThisVisitor() {
  // Request time, not build time: the session's expiry is checked against the current time.
  await connection();
  const access = accessOfSession((await cookies()).get(ACCESS_COOKIE)?.value);
  return <SearchBox initialAccess={access.state} />;
}

function IdeasSkeleton() {
  return (
    <div aria-hidden="true">
      <Skeleton className="h-4 w-32" />
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-32" />
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6 sm:py-20">
      <h1 className="text-3xl font-semibold tracking-tight text-ink sm:text-4xl">Plan trips that fit your budget</h1>
      <p className="mt-3 text-lg text-muted">
        Describe your trip in one sentence. SmartTrip searches flights and hotels, checks every total against your
        budget, and shows complete packages, best match first.
      </p>
      <SearchProvider>
        <div className="mt-8">
          {/* The same height as the empty search box, so nothing moves when it arrives. */}
          <Suspense fallback={<Skeleton className="h-[8.75rem]" />}>
            <SearchForThisVisitor />
          </Suspense>
        </div>
        <div className="mt-12">
          <Suspense fallback={<IdeasSkeleton />}>
            <IdeasForThisMonth />
          </Suspense>
        </div>
      </SearchProvider>
    </main>
  );
}
