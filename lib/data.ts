/* eslint-disable @typescript-eslint/no-explicit-any */
import footballJson from "../data/football.json";
import basketballJson from "../data/basketball.json";

type Json = any;

export const footballData = () => footballJson as Json;
export const basketballData = () => basketballJson as Json;
