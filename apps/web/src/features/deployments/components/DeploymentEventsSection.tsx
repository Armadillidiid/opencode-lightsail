import type { DeploymentEvent } from "@opencode-bazook/contracts";
import { Badge } from "#/components/ui/badge.tsx";

const eventVariant: Record<
  DeploymentEvent["level"],
  "secondary" | "outline" | "destructive"
> = {
  error: "destructive",
  warn: "outline",
  info: "secondary",
};

export interface DeploymentEventsSectionProps {
  readonly events: readonly DeploymentEvent[];
  readonly truncated: boolean;
}

export function DeploymentEventsSection({
  events,
  truncated,
}: DeploymentEventsSectionProps) {
  return (
    <section aria-labelledby="deployment-events-title" className="space-y-3">
      <div>
        <h2 id="deployment-events-title" className="text-base font-medium">
          Event feed
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Events are ordered by sequence number.
        </p>
      </div>
      {events.length === 0 ? (
        <p className="rounded-lg border border-dashed bg-background/60 px-3 py-4 text-sm text-muted-foreground">
          No events yet.
        </p>
      ) : (
        <ol
          className="space-y-2"
          aria-label="Deployment events"
          aria-live="polite"
        >
          {events.map((event) => (
            <li
              key={event.seq}
              className="rounded-lg border bg-muted/25 px-3 py-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">
                  #{event.seq}
                </span>
                <Badge variant={eventVariant[event.level]}>{event.level}</Badge>
                <time
                  dateTime={event.timestamp}
                  className="font-mono text-xs text-muted-foreground"
                >
                  {event.timestamp}
                </time>
              </div>
              <p className="mt-1.5 break-words">{event.message}</p>
            </li>
          ))}
        </ol>
      )}
      {truncated && (
        <p className="text-xs text-muted-foreground">
          Older events were truncated by the Local connector.
        </p>
      )}
    </section>
  );
}
