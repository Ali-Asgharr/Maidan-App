const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const errorHandler = require('./middleware/errorHandler');

// Import routes
const authRoutes = require('./routes/auth.routes');
const facilityRoutes = require('./routes/facility.routes');
const categoryRoutes = require('./routes/category.routes');
const paymentMethodRoutes = require('./routes/paymentMethod.routes');
const sportTypeRoutes = require('./routes/sportType.routes');
const investorRoutes = require('./routes/investor.routes');
const bookingRoutes = require('./routes/booking.routes');
const expenseRoutes = require('./routes/expense.routes');
const uploadRoutes = require('./routes/upload.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const aiQueryRoutes = require('./routes/aiQuery.routes');

const app = express();

// Trust the first hop's X-Forwarded-For (reverse proxy / load balancer in
// front of the app in production) so express-rate-limit keys off the real
// client IP instead of the proxy's — without this, every request looks like
// it comes from the same IP and one abusive client can rate-limit everyone.
app.set('trust proxy', 1);

// Middlewares
app.use(helmet());
// Not a helmet default — this is a JSON API, so it never needs the camera,
// microphone, or geolocation regardless of what serves the frontend.
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
// credentials: true is deliberately omitted — the frontend authenticates
// with a Bearer token, not cookies, so there's nothing that needs it, and
// pairing it with the wildcard CORS_ORIGIN default browsers reject anyway
// (Access-Control-Allow-Origin: * is invalid alongside
// Access-Control-Allow-Credentials: true).
app.use(cors({ origin: config.corsOrigin }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health Check Route
app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    status: 'healthy',
    timestamp: new Date().toISOString(),
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/facilities', facilityRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/payment-methods', paymentMethodRoutes);
app.use('/api/sport-types', sportTypeRoutes);
app.use('/api/investors', investorRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/admin', uploadRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai', aiQueryRoutes);

// 404 Route Handler
app.use((req, res, next) => {
  res.status(404).json({
    success: false,
    error: `Cannot ${req.method} ${req.originalUrl}`,
  });
});

// Global Error Middleware
app.use(errorHandler);

// Start Server
if (process.env.NODE_ENV !== 'test') {
  app.listen(config.port, () => {
    console.log(`🚀 Maidan Backend Server running on port ${config.port}`);
    console.log(`📡 Environment: ${process.env.NODE_ENV || 'development'}`);
  });
}

module.exports = app;
