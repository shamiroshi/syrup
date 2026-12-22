import { NavLink } from "react-router-dom";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { SyrupLogo } from "./SyrupLogo";
import { useTheme } from "../theme";

const links = [
  { to: "/", label: "Pools" },
  { to: "/create", label: "Create" },
  { to: "/syrup", label: "$SYRUP" },
  { to: "/how", label: "How it works" },
];

export function Header() {
  const { theme, toggle } = useTheme();
  return (
    <>
      <header className="topbar">
        <NavLink to="/" className="brand">
          <SyrupLogo />
          <span>
            Syrup
            <small>syrup.ac</small>
          </span>
        </NavLink>
        <nav className="nav">
          {links.map((link) => (
            <NavLink key={link.to} to={link.to} className={({ isActive }) => (isActive ? "active" : "")}>
              {link.label}
            </NavLink>
          ))}
        </nav>
        <div className="top-actions">
          <button className="theme-toggle" onClick={toggle} aria-label="Toggle light and dark mode">
            {theme === "dark" ? "☀" : "☾"}
          </button>
          <WalletMultiButton />
        </div>
      </header>
      <nav className="mobile-nav">
        {links.map((link) => (
          <NavLink key={link.to} to={link.to} className={({ isActive }) => (isActive ? "active" : "")}>
            {link.label}
          </NavLink>
        ))}
      </nav>
    </>
  );
}
