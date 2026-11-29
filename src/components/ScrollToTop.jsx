import { useEffect, useRef } from "react";
import useNativeShell from "@/lib/useNativeShell";
import { useLocation, useNavigationType } from "react-router-dom";

const getHashId = (hash) => {
  const rawId = hash.slice(1);

  try {
    return decodeURIComponent(rawId);
  } catch {
    return rawId;
  }
};

export default function ScrollToTop() {
  const { pathname, hash, key } = useLocation();
  const navigationType = useNavigationType();
  const nativeShell = useNativeShell();
  const positions = useRef(new Map());

  useEffect(() => {
    const surface = nativeShell ? document.getElementById("root") : window;
    if (!surface) return;
    const rememberPosition = () => {
      if (nativeShell) positions.current.set(key, surface.scrollTop);
    };
    if (navigationType === "POP") {
      if (nativeShell) surface.scrollTo({ top: positions.current.get(key) ?? 0, behavior: "instant" });
      return rememberPosition;
    }

    if (hash) {
      const id = getHashId(hash);
      const timer = window.setTimeout(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
      }, 50);
      return () => { window.clearTimeout(timer); rememberPosition(); };
    }

    surface.scrollTo({ top: 0, left: 0, behavior: "instant" });
    return rememberPosition;
  }, [pathname, hash, key, navigationType, nativeShell]);

  return null;
}
