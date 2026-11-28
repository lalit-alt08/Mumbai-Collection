import axios from "axios";
import { readRetryDelayMs, shouldRetryRead } from "../utils/readRetry.js";
import API_BASE from "../config/api.js";

const authApi = axios.create({
  baseURL: API_BASE,
  withCredentials: true,
  headers: {
    "X-Mumbai-Panel": "employee",
  },
  timeout: 12000,
});

authApi.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error?.config;
    if (!config || config._readRetry || !shouldRetryRead(error, config)) {
      return Promise.reject(error);
    }
    const delayMs = readRetryDelayMs(error);
    if (delayMs === null) return Promise.reject(error);
    config._readRetry = true;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return authApi(config);
  }
);

export const loginEmployee = async (email, password) => {
  const response = await authApi.post("/auth/login", {
    email,
    password,
    context: "employee",
  });

  return response.data;
};

export const getCurrentUser = async ({ optional = false } = {}) => {
  const response = await authApi.get("/auth/me", {
    params: {
      context: "employee",
      ...(optional ? { optional: "1" } : {}),
    },
  });

  return response.data;
};

export const logoutEmployee = async ({ force = false } = {}) => {
  const response = await authApi.post("/auth/logout", {
    context: "employee",
    force: force === true,
  });

  return response.data;
};
