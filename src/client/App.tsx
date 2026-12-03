import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AuthProvider } from './auth.tsx';
import { RequireAuth, Shell } from './layout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { FoodsPage } from './pages/FoodsPage.tsx';
import { DiaryPage } from './pages/DiaryPage.tsx';
import { NutritionPage } from './pages/NutritionPage.tsx';
import { RecipesPage } from './pages/RecipesPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<RequireAuth />}>
            <Route element={<Shell />}>
              <Route index element={<Navigate to="/diary" replace />} />
              <Route path="/diary" element={<DiaryPage />} />
              <Route path="/nutrition" element={<NutritionPage />} />
              <Route path="/foods" element={<FoodsPage />} />
              <Route path="/recipes" element={<RecipesPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/diary" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
