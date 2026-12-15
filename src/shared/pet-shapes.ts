import type { PetId } from "./types";

/** A pet is one filled shape and two eyes, on a 48 by 48 canvas. */
export interface PetShape {
  id: PetId;
  name: string;
  d: string;
  eyeY: number;
  eyeLeft: number;
  eyeRight: number;
}

export const PETS: PetShape[] = [
  {
    id: "blip",
    name: "Blip",
    d: "M24 11a13 13 0 1 0 0 26a13 13 0 1 0 0-26zM22.5 2h3v7h-3zM22.5 39h3v7h-3z",
    eyeY: 23,
    eyeLeft: 19.5,
    eyeRight: 28.5,
  },
  {
    id: "glim",
    name: "Glim",
    d: "M24 3c2 11 6 15 17 21-11 4-15 8-17 21-2-13-6-17-17-21 11-6 15-10 17-21z",
    eyeY: 24,
    eyeLeft: 20.5,
    eyeRight: 27.5,
  },
  {
    id: "pop",
    name: "Pop",
    d: "M24 4l4.5 9.5L38 10l-3.5 9.5L43 24l-8.5 4.5L38 38l-9.5-3.5L24 44l-4.5-9.5L10 38l3.5-9.5L5 24l8.5-4.5L10 10l9.5 3.5z",
    eyeY: 23.5,
    eyeLeft: 20.5,
    eyeRight: 27.5,
  },
  {
    id: "puff",
    name: "Puff",
    d: "M6 28a9 9 0 1 0 18 0a9 9 0 1 0-18 0zM13 20a11 11 0 1 0 22 0a11 11 0 1 0-22 0zM24 28a9 9 0 1 0 18 0a9 9 0 1 0-18 0zM14 27v10h20V27z",
    eyeY: 25,
    eyeLeft: 20,
    eyeRight: 28,
  },
  {
    id: "tally",
    name: "Tally",
    d: "M12 22a12 12 0 1 1 24 0a12 12 0 1 1-24 0zM3 28c0-2.2 9.4-4 21-4s21 1.8 21 4-9.4 4-21 4-21-1.8-21-4z",
    eyeY: 19,
    eyeLeft: 20,
    eyeRight: 28,
  },
  {
    id: "drift",
    name: "Drift",
    d: "M10 24a14 14 0 0 1 28 0v4H10zM13 30h4v9h-4zM22 30h4v13h-4zM31 30h4v9h-4z",
    eyeY: 21,
    eyeLeft: 20,
    eyeRight: 28,
  },
];
