import React from "react";
import loader from "../../../shared/uiverseLoading.svg?inline";

export default function LoadingSpinner({ size = 20, className = "" }) {
  return (
    <img
      src={loader}
      alt=""
      width={size}
      height={size}
      className={`inline-block shrink-0 align-middle ${className}`}
    />
  );
}
