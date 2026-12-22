import { Route, Routes } from "react-router-dom";
import { Header } from "./components/Header";
import { PoolsPage } from "./pages/Pools";
import { PoolDetailPage } from "./pages/PoolDetail";
import { CreatePoolPage } from "./pages/CreatePool";
import { SyrupPage } from "./pages/Syrup";
import { HowPage } from "./pages/How";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { SyrupLogo } from "./components/SyrupLogo";

export default function App() {
  return (
    <div className="app-shell">
      <Header />
      <main className="page">
        <ErrorBoundary>
          <Routes>
            <Route path="/" element={<PoolsPage />} />
            <Route path="/pool/:poolId" element={<PoolDetailPage />} />
            <Route path="/create" element={<CreatePoolPage />} />
            <Route path="/syrup" element={<SyrupPage />} />
            <Route path="/how" element={<HowPage />} />
          </Routes>
        </ErrorBoundary>
      </main>
      <footer className="footer">
        <div className="footer-brand">
          <SyrupLogo size={28} />
          <strong>Syrup</strong>
        </div>
        Syrup Automagically-compounding (syrup.ac) — watch your stack grow in front of your eyes. Withdraw at any moment.
        Estimated APR is not a promise.
      </footer>
    </div>
  );
}
