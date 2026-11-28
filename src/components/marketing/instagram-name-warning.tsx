import { Alert } from "@/components/ui/alert";

// Shown above a leads list when Instagram refused the sender-name lookup
// (see retryPlaceholderInstagramNames in src/lib/workflow.ts).
export function InstagramNameWarning({ error }: { error: { message: string; tokenInvalid: boolean } | null }) {
  if (!error) return null;
  return (
    <Alert variant="warning" className="mb-4">
      {error.tokenInvalid ? (
        <>
          Some Instagram enquiries show as &quot;Instagram enquiry&quot; because the Instagram connection has expired,
          so Instagram won&apos;t say who sent them. Ask an admin to renew the Instagram access token
          (INSTAGRAM_TOKEN). The real names will appear by themselves once it&apos;s renewed. Until then, replies sent
          from this app to Instagram won&apos;t go through.
        </>
      ) : (
        <>Couldn&apos;t get the sender&apos;s name from Instagram: {error.message}</>
      )}
    </Alert>
  );
}
