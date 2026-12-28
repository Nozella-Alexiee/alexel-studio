import { RouterProvider, useRouter, type RoutePath } from "./lib/router";
import { AppProvider } from "./lib/appContext";
import { AxBackdropShader } from "./components/AxBackdropShader";
import { Navbar } from "./components/Navbar";
import { Footer } from "./components/Footer";
import { CommandPalette } from "./components/CommandPalette";
import { Lightbox } from "./components/Lightbox";
import { HomePage } from "./pages/HomePage";
import { DownloadPage } from "./pages/DownloadPage";
import { EcosystemPage } from "./pages/EcosystemPage";
import { ChangelogPage } from "./pages/ChangelogPage";
import { DocsPage } from "./pages/DocsPage";
import { HelpPage } from "./pages/HelpPage";

function Shell() {
  const { route } = useRouter();
  return (
    <>
      <AxBackdropShader active={route === "/"} />
      <Navbar />
      {route === "/download" && <DownloadPage />}
      {route === "/ecosystem" && <EcosystemPage />}
      {route === "/changelog" && <ChangelogPage />}
      {route === "/docs" && <DocsPage />}
      {route === "/help" && <HelpPage />}
      {route === "/" && <HomePage />}
      <Footer />
      <CommandPalette />
      <Lightbox />
    </>
  );
}

export function App({ initialRoute }: { initialRoute?: RoutePath }) {
  return (
    <RouterProvider initialRoute={initialRoute}>
      <AppProvider>
        <Shell />
      </AppProvider>
    </RouterProvider>
  );
}
