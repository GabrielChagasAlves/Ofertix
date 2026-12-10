import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useNavigate } from "react-router-dom";

export function GlobalSearch() {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <form
      className="app-global-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const q = value.trim();
        navigate(q ? `/produtos?tab=produtos&q=${encodeURIComponent(q)}` : "/produtos?tab=produtos");
        ref.current?.blur();
      }}
    >
      <Search size={17} aria-hidden="true" />
      <input ref={ref} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Buscar produtos, marcas ou categorias" aria-label="Buscar produtos" />
      <kbd>Ctrl K</kbd>
    </form>
  );
}
