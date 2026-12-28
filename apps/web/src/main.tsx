import ReactDOM from "react-dom/client";
import { RegistryContext } from "@effect/atom-react";
import { RouterProvider } from "@tanstack/react-router";
import { appAtomRegistry } from "./lib/atom-registry.ts";
import { getRouter } from "./router";

const router = getRouter();

const rootElement = document.getElementById("app");

if (rootElement !== null && rootElement.innerHTML === "") {
  const root = ReactDOM.createRoot(rootElement);
  root.render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
  );
}
