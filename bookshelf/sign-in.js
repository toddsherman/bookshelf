"use strict";
const base = "{{base}}";
// Addresses here ignore capitals but sign-ins don't, so settle on the one the app uses.
if (base && location.pathname !== base) location.replace(base);
const form = document.querySelector("form");
const input = document.querySelector("#code");
const error = document.querySelector("#error");
const button = form.querySelector("button");

// A Home Screen app keeps its own sign-in, so on an iPad it's best to install it first.
const touch = /iPad|iPhone/.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
document.querySelector("#install").hidden = !touch || installed;

form.onsubmit = async (e) => {
  e.preventDefault();
  error.textContent = "";
  button.disabled = true;
  try {
    const response = await fetch(base + "/api/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: input.value }),
    });
    if (response.ok) return location.reload();
    error.textContent = (await response.json()).error;
  } catch {
    error.textContent = "Couldn’t reach the bookshelf. Check the internet connection and try again.";
  }
  button.disabled = false;
  input.select();
};
