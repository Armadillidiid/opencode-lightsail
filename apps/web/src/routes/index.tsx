import { createFileRoute } from "@tanstack/react-router";

import { Button } from "#/components/ui/button.tsx";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <main className="p-8">
      <h1 className="text-4xl font-bold">OpenCode Bazook</h1>
      <p className="mt-4 text-lg">Web application scaffold.</p>
      <Button className="mt-6">Get started</Button>
    </main>
  );
}
