import { lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/hooks/useAuth";
import { PageLoading } from "@/components/DeviceGate";
import { loadChatRoom } from "@/lib/prefetchScreens";
import CallRoute from "./pages/CallRoute.tsx";
import { LanguageProvider } from "@/lib/i18n/LanguageProvider";
import Index from "./pages/Index.tsx";
import NotFound from "./pages/NotFound.tsx";
import Home from "./pages/Home.tsx";
import MessageNotifier from "./components/MessageNotifier.tsx";
import PresenceHeartbeat from "./components/PresenceHeartbeat.tsx";
import IncomingCallScreen from "./components/IncomingCallScreen.tsx";
import CallSetupPrompt from "./components/CallSetupPrompt.tsx";
import DeviceGate from "./components/DeviceGate.tsx";
import ErrorBoundary from "./components/ErrorBoundary.tsx";
import BackButtonGuard from "./components/BackButtonGuard.tsx";
import GoogleOAuthReturnListener from "./components/GoogleOAuthReturnListener.tsx";
import ActiveCallHost from "./components/call/ActiveCallHost.tsx";
import CallRecovery from "./components/call/CallRecovery.tsx";
import NativeNavigateBridge from "./components/NativeNavigateBridge.tsx";
import AndroidAppPrompt from "./components/AndroidAppPrompt.tsx";
import AccountGuard from "./components/AccountGuard.tsx";
import RouteMemory from "./components/RouteMemory.tsx";
import OfflineBanner from "@/components/OfflineBanner";
import AppGoogleHandoff from "./components/AppGoogleHandoff.tsx";
import { isAppGoogleStart, pendingAppGoogleReturn } from "@/lib/appGoogleHandoff";

// Opened less often: each loads the first time it is needed.
const Login = lazy(() => import("./pages/Login.tsx"));
const Register = lazy(() => import("./pages/Register.tsx"));
const AddPhone = lazy(() => import("./pages/AddPhone.tsx"));
const Welcome = lazy(() => import("./pages/Welcome.tsx"));
const AppSetup = lazy(() => import("./pages/AppSetup.tsx"));
const ChatRoom = lazy(loadChatRoom);
const Contacts = lazy(() => import("./pages/Contacts.tsx"));
const Profile = lazy(() => import("./pages/Profile.tsx"));
const Settings = lazy(() => import("./pages/Settings.tsx"));
const PhoneSettings = lazy(() => import("./pages/PhoneSettings.tsx"));
const SettingsPreferences = lazy(() => import("./pages/SettingsPreferences.tsx"));
const ChatBackup = lazy(() => import("./pages/ChatBackup.tsx"));
const AppSettings = lazy(() => import("./pages/AppSettings.tsx"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword.tsx"));
const ResetPassword = lazy(() => import("./pages/ResetPassword.tsx"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail.tsx"));
const VerifyResetCode = lazy(() => import("./pages/VerifyResetCode.tsx"));
const VerifyDevice = lazy(() => import("./pages/VerifyDevice.tsx"));
const GoogleReturn = lazy(() => import("./pages/GoogleReturn.tsx"));
const OutboundCall = lazy(() => import("./pages/OutboundCall.tsx"));
const BlockedPeople = lazy(() => import("./pages/BlockedPeople.tsx"));
const NewContact = lazy(() => import("./pages/NewContact.tsx"));
const InviteFriends = lazy(() => import("./pages/InviteFriends.tsx"));
const MicTest = lazy(() => import("./pages/MicTest.tsx"));
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy.tsx"));
const TermsOfService = lazy(() => import("./pages/TermsOfService.tsx"));
const SendFeedback = lazy(() => import("./pages/SendFeedback.tsx"));
const Admin = lazy(() => import("./pages/Admin.tsx"));
const AccountSuspended = lazy(() => import("./pages/AccountSuspended.tsx"));
const DeleteAccountInfo = lazy(() => import("./pages/DeleteAccountInfo.tsx"));

const queryClient = new QueryClient();

// Browser tab signing in to Google for the Android app (appGoogleHandoff.ts):
// it only passes through to Google, or hands the result back to the app.
const appGoogleResult = pendingAppGoogleReturn();
const appGooglePassThrough = !appGoogleResult && isAppGoogleStart();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem>
      <LanguageProvider>
      <AuthProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          {appGoogleResult ? (
            <AppGoogleHandoff result={appGoogleResult} />
          ) : appGooglePassThrough ? null : (
          <BrowserRouter>
            <AndroidAppPrompt />
            <AccountGuard />
            <RouteMemory />
            <GoogleOAuthReturnListener />
            <OfflineBanner />
            <NativeNavigateBridge />
            <DeviceGate>
              <BackButtonGuard />
              <MessageNotifier />
              <PresenceHeartbeat />
              <IncomingCallScreen />
              <CallSetupPrompt />
              <ErrorBoundary>
                {/* Screens other than the first ones load when opened, so
                    the app starts with far less to download. */}
                <Suspense fallback={<PageLoading />}>
                <Routes>
                  <Route path="/" element={<Index />} />
                  <Route path="/register" element={<Register />} />
                  <Route path="/add-phone" element={<AddPhone />} />
                  <Route path="/login" element={<Login />} />
                  <Route path="/auth/google-return" element={<GoogleReturn />} />
                  <Route path="/welcome" element={<Welcome />} />
                  <Route path="/setup" element={<AppSetup />} />
                  <Route path="/home" element={<Home />} />
                  <Route path="/chat/:id" element={<ChatRoom />} />
                  <Route path="/call/:id" element={<CallRoute />} />
                  <Route path="/contacts" element={<Contacts />} />
                  <Route path="/contacts/new" element={<NewContact />} />
                  <Route path="/invite" element={<InviteFriends />} />
                  <Route path="/profile" element={<Profile />} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/settings/preferences" element={<SettingsPreferences />} />
                  <Route path="/settings/phone" element={<PhoneSettings />} />
                  <Route path="/settings/backup" element={<ChatBackup />} />
                  <Route path="/settings/app" element={<AppSettings />} />
                  <Route path="/settings/blocked" element={<BlockedPeople />} />
                  <Route path="/forgot-password" element={<ForgotPassword />} />
                  <Route path="/verify-reset-code" element={<VerifyResetCode />} />
                  <Route path="/reset-password" element={<ResetPassword />} />
                  <Route path="/verify-email" element={<VerifyEmail />} />
                  <Route path="/verify-device" element={<VerifyDevice />} />
                  <Route path="/dial/:number" element={<OutboundCall />} />
                  <Route path="/mic-test" element={<MicTest />} />
                  <Route path="/privacy" element={<PrivacyPolicy />} />
                  <Route path="/terms" element={<TermsOfService />} />
                  <Route path="/settings/feedback" element={<SendFeedback />} />
                  <Route path="/admin" element={<Admin />} />
                  <Route path="/account-suspended" element={<AccountSuspended />} />
                  <Route path="/delete-account" element={<DeleteAccountInfo />} />
                  {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                  <Route path="*" element={<NotFound />} />
                </Routes>
                </Suspense>
              </ErrorBoundary>
            </DeviceGate>
            {/* Outside <Routes> (and the sign-in gate, which can briefly show
                a loading screen) so an ongoing call survives navigation. */}
            <ErrorBoundary>
              <ActiveCallHost />
            </ErrorBoundary>
            <CallRecovery />
          </BrowserRouter>
          )}
        </TooltipProvider>
      </AuthProvider>
      </LanguageProvider>
    </ThemeProvider>
  </QueryClientProvider>
);

export default App;
