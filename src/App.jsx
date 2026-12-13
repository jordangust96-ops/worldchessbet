import { lazy, Suspense, useLayoutEffect } from "react";
import { HelmetProvider } from "react-helmet-async";
import { BrowserRouter as Router, useLocation } from "react-router-dom";
import ScrollToTop from "@/components/ScrollToTop";
import GoogleAnalyticsTracker from "@/components/GoogleAnalyticsTracker";
import CookiePreferences from "@/components/CookiePreferences";
import Landing from "@/pages/Landing";

const AuthenticatedApplication = lazy(() => import("@/AuthenticatedApplication"));

import LoadingScreen from "@/components/LoadingScreen";
import useNativeShell from "@/lib/useNativeShell";
import { isInsetNativeShell } from "@/lib/nativeShell";
const Login = lazy(() => import("@/pages/Login"));

function hasBase44Session(search) {
  const params = new URLSearchParams(search);
  if (params.has("access_token") || params.get("clear_access_token") === "true") {
    return true;
  }

  try {
    return Boolean(
      window.localStorage.getItem("base44_access_token") ||
      window.localStorage.getItem("token")
    );
  } catch {
    return false;
  }
}

function ApplicationRouter() {
  const location = useLocation();
  const nativeShell = useNativeShell();
  useLayoutEffect(() => {
    // Presentation only: keep the native scroll surface inside the system UI.
    const classes = document.documentElement.classList;
    classes.toggle("chessbet-native", nativeShell);
    classes.toggle("chessbet-native-inset", nativeShell && isInsetNativeShell());
    return () => classes.remove("chessbet-native", "chessbet-native-inset");
  }, [nativeShell]);
  const showLeanPublicLanding =
    location.pathname === "/" && !hasBase44Session(location.search);

  return (
    <>
      <ScrollToTop />
      <GoogleAnalyticsTracker />
      <CookiePreferences />
      {showLeanPublicLanding ? (
        nativeShell ? <Suspense fallback={<LoadingScreen />}><Login nativeWelcome /></Suspense> : <Landing />
      ) : (
        <Suspense fallback={<LoadingScreen />}>
          <AuthenticatedApplication />
        </Suspense>
      )}
    </>
  );
}

export default function App() {
  return (
    <HelmetProvider>
      <Router>
        <ApplicationRouter />
      </Router>
    </HelmetProvider>
  );
}
